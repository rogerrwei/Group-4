const MODE_COPY = {
  ungrouped_only: {
    help: "Groups tabs that are not already in a group. Existing groups stay put.",
    action: "Group this window",
  },
  merge_smart: {
    help: "Adds ungrouped tabs to groups that match, and makes new groups for the rest.",
    action: "Group this window",
  },
  regroup_all: {
    help: "Replaces the groups in this window.",
    action: "Regroup this window",
  },
};

const help = document.querySelector("#help");
const warning = document.querySelector("#warning");
const group = document.querySelector("#group");
const status = document.querySelector("#status");
const reorder = document.querySelector("#reorder");
const collapse = document.querySelector("#collapse");
const modes = [...document.querySelectorAll('input[name="mode"]')];

let windowStats = { grouped: 0, ungrouped: 0 };

function selectedMode() {
  const picked = modes.find((input) => input.checked);
  return picked ? picked.value : "ungrouped_only";
}

function renderMode() {
  const mode = selectedMode();
  const copy = MODE_COPY[mode] || MODE_COPY.ungrouped_only;
  help.textContent = copy.help;
  group.textContent = copy.action;
  if (mode === "regroup_all") {
    const count = windowStats.grouped;
    warning.hidden = false;
    warning.textContent =
      count > 0
        ? `This window has ${count} grouped ${count === 1 ? "tab" : "tabs"}. Regrouping replaces those groups.`
        : "This replaces the groups already in this window.";
  } else {
    warning.hidden = true;
  }
}

function extensionApi() {
  return globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome : null;
}

async function savePrefs() {
  const api = extensionApi();
  if (!api) return;
  await api.runtime.sendMessage({
    type: "group-four-prefs",
    prefs: {
      mode: selectedMode(),
      reorderTabs: reorder.checked,
      collapseGroups: collapse.checked,
    },
  });
}

modes.forEach((input) => {
  input.addEventListener("change", () => {
    renderMode();
    void savePrefs();
  });
});
reorder.addEventListener("change", () => void savePrefs());
collapse.addEventListener("change", () => void savePrefs());

group.addEventListener("click", async () => {
  const api = extensionApi();
  await savePrefs();
  group.disabled = true;
  if (!api) {
    status.textContent = "Open this panel from the Group Four icon.";
    group.disabled = false;
    return;
  }
  try {
    status.textContent = "Grouping this window…";
    const outcome = await api.runtime.sendMessage({ type: "group-four-group" });
    status.textContent = (outcome && outcome.message) || "Grouping finished.";
  } catch (error) {
    status.textContent = "Grouping failed. No tabs were closed.";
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
    windowStats = { grouped: state.grouped || 0, ungrouped: state.ungrouped || 0 };
  } catch {
    status.textContent = "Group Four could not read its settings.";
  }
  renderMode();
}

void loadState();
