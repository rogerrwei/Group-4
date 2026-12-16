const MODE_COPY = {
  ungrouped_only: {
    help: "Groups tabs that are not already in a group. Existing groups stay put.",
    action: "Group tabs",
  },
  merge_smart: {
    help: "Adds ungrouped tabs to groups that match, and makes new groups for the rest.",
    action: "Group tabs",
  },
  regroup_all: {
    help: "Replaces the groups in this window. You can undo that.",
    action: "Preview regroup",
  },
};

const help = document.querySelector("#help");
const warning = document.querySelector("#warning");
const group = document.querySelector("#group");
const cancel = document.querySelector("#cancel");
const preview = document.querySelector("#preview");
const status = document.querySelector("#status");
const undo = document.querySelector("#undo");
const reorder = document.querySelector("#reorder");
const collapse = document.querySelector("#collapse");
const clickToGroup = document.querySelector("#click-to-group");
const modes = [...document.querySelectorAll('input[name="mode"]')];

let windowStats = { grouped: 0, ungrouped: 0 };
let showingPreview = false;

function selectedMode() {
  const picked = modes.find((input) => input.checked);
  return picked ? picked.value : "ungrouped_only";
}

function renderMode() {
  const mode = selectedMode();
  const copy = MODE_COPY[mode] || MODE_COPY.ungrouped_only;
  help.textContent = copy.help;
  group.textContent = mode === "regroup_all" && showingPreview ? "Apply regroup" : copy.action;
  cancel.hidden = !showingPreview;
  if (!showingPreview) {
    preview.hidden = true;
    preview.replaceChildren();
  }
  if (mode === "regroup_all") {
    const count = windowStats.grouped;
    warning.hidden = false;
    warning.textContent =
      count > 0
        ? `This window has ${count} grouped ${count === 1 ? "tab" : "tabs"}. Regrouping replaces those groups. You can undo it.`
        : "This replaces the groups already in this window. You can undo it.";
  } else {
    warning.hidden = true;
  }
}

function extensionApi() {
  return globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome : null;
}

async function savePrefs(extra) {
  const api = extensionApi();
  if (!api) return;
  await api.runtime.sendMessage({
    type: "group-four-prefs",
    prefs: {
      mode: selectedMode(),
      reorderTabs: reorder.checked,
      collapseGroups: collapse.checked,
      clickToGroup: clickToGroup.checked,
      ...extra,
    },
  });
}

function clearPreview() {
  const wasShowing = showingPreview;
  showingPreview = false;
  renderMode();
  const api = extensionApi();
  if (wasShowing && api) void api.runtime.sendMessage({ type: "group-four-cancel" });
}

function showPreview(groups) {
  preview.replaceChildren();
  for (const item of groups || []) {
    const row = document.createElement("li");
    const count = Number(item.count) || 0;
    row.textContent = `${item.name}, ${count} ${count === 1 ? "tab" : "tabs"}`;
    preview.append(row);
  }
  preview.hidden = false;
  showingPreview = true;
  renderMode();
}

modes.forEach((input) => {
  input.addEventListener("change", () => {
    if (showingPreview) clearPreview();
    else renderMode();
    void savePrefs();
  });
});
reorder.addEventListener("change", () => void savePrefs());
collapse.addEventListener("change", () => void savePrefs());
clickToGroup.addEventListener("change", () => void savePrefs());

cancel.addEventListener("click", () => {
  clearPreview();
  status.textContent = "Regroup cancelled. The tabs stayed as they were.";
  group.focus();
});

group.addEventListener("click", async () => {
  const api = extensionApi();
  await savePrefs();
  group.disabled = true;
  undo.disabled = true;
  cancel.disabled = true;
  if (!api) {
    status.textContent = "Open this panel from the Group Four icon.";
    group.disabled = false;
    cancel.disabled = false;
    return;
  }
  try {
    if (selectedMode() === "regroup_all" && showingPreview) {
      status.textContent = "Applying the regroup…";
      const outcome = await api.runtime.sendMessage({ type: "group-four-apply" });
      showingPreview = false;
      renderMode();
      status.textContent = (outcome && outcome.message) || "Grouping finished.";
      undo.disabled = !(outcome && outcome.undo);
      return;
    }
    if (selectedMode() === "regroup_all") {
      status.textContent = "Reading this window…";
      const outcome = await api.runtime.sendMessage({ type: "group-four-group", preview: true });
      if (outcome && outcome.result === "preview" && outcome.groups && outcome.groups.length) {
        showPreview(outcome.groups);
        status.textContent = outcome.message;
      } else {
        status.textContent = (outcome && outcome.message) || "There are not enough tabs to group.";
      }
      undo.disabled = !(outcome && outcome.undo);
      return;
    }
    status.textContent = "Grouping this window…";
    const outcome = await api.runtime.sendMessage({ type: "group-four-group" });
    status.textContent = (outcome && outcome.message) || "Grouping finished.";
    undo.disabled = !(outcome && outcome.undo);
  } catch (error) {
    status.textContent = "Grouping failed. Some tabs may have moved.";
    try {
      const state = await api.runtime.sendMessage({ type: "group-four-state" });
      undo.disabled = !(state && state.undo);
      if (state && state.undo) {
        status.textContent = "Grouping failed. Some tabs may have moved. Undo restores groups in this window.";
      }
    } catch {
      undo.disabled = true;
    }
  } finally {
    group.disabled = false;
    cancel.disabled = false;
    if (showingPreview) group.focus();
  }
});

undo.addEventListener("click", async () => {
  const api = extensionApi();
  if (!api) return;
  undo.disabled = true;
  group.disabled = true;
  status.textContent = "Restoring the previous groups…";
  try {
    const outcome = await api.runtime.sendMessage({ type: "group-four-undo" });
    status.textContent = (outcome && outcome.message) || "Nothing to undo.";
    undo.disabled = !(outcome && outcome.undo);
  } catch (error) {
    status.textContent = "Undo failed. No tabs were closed.";
    undo.disabled = false;
  } finally {
    group.disabled = false;
  }
});

window.addEventListener("pagehide", () => {
  const api = extensionApi();
  if (api) void api.runtime.sendMessage({ type: "group-four-sync-popup" });
});

async function loadState() {
  const api = extensionApi();
  if (!api) {
    renderMode();
    return;
  }
  try {
    const state = await api.runtime.sendMessage({ type: "group-four-state" });
    if (!state) return;
    const mode = modes.find((input) => input.value === state.mode);
    if (mode) mode.checked = true;
    reorder.checked = state.reorderTabs !== false;
    collapse.checked = state.collapseGroups !== false;
    clickToGroup.checked = state.clickToGroup === true;
    undo.disabled = !state.undo;
    if (state.undo && state.undoHint) status.textContent = state.undoHint;
    windowStats = { grouped: state.grouped || 0, ungrouped: state.ungrouped || 0 };
  } catch {
    status.textContent = "Group Four could not read its settings.";
  }
  renderMode();
}

void loadState();
