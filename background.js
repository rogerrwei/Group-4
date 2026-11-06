importScripts("group.js");

const DEFAULT_MODE = "ungrouped_only";
const COLORS = [
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
];

const ICON_SQUARE_COLORS = [
  "rgb(76, 141, 255)",
  "rgb(61, 220, 151)",
  "rgb(192, 132, 252)",
  "rgb(255, 176, 32)",
];

const MODES = {
  ungrouped_only: {
    title: "Only ungrouped tabs",
    tooltip: "Group Four: only ungrouped tabs",
  },
  regroup_all: {
    title: "Regroup all tabs",
    tooltip: "Group Four: regroup all tabs",
  },
  merge_smart: {
    title: "Keep and adjust groups",
    tooltip: "Group Four: keep and adjust groups",
  },
};

const SKIP_URL_PREFIXES = [
  "chrome://",
  "chrome-extension://",
  "about:",
  "edge://",
  "devtools://",
];

let iconTimer = null;
let iconFrame = 0;
let iconRestoreTimer = null;
let busy = false;
let cachedMode = DEFAULT_MODE;
let modeReady = false;

const RESULT_HOLD_MS = 700;

const RESULT_BORDERS = {
  green: "rgb(22, 163, 74)",
  red: "rgb(192, 57, 43)",
  grey: "rgb(107, 114, 128)",
};

chrome.runtime.onInstalled.addListener(() => {
  void setupMenus();
});

chrome.runtime.onStartup.addListener(() => {
  void restoreMode();
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (!MODES[info.menuItemId]) return;
  await setMode(info.menuItemId);
});

chrome.action.onClicked.addListener(async (tab) => {
  await groupCurrentWindow(tab.windowId);
});

let menuSetup = Promise.resolve();

function setupMenus() {
  const run = menuSetup.then(installMenus, installMenus);
  menuSetup = run.then(
    () => {},
    () => {}
  );
  return run;
}

async function restoreMode() {
  const { mode } = await chrome.storage.local.get("mode");
  cachedMode = MODES[mode] ? mode : DEFAULT_MODE;
  modeReady = true;
  await chrome.storage.local.set({ mode: cachedMode });
  await updateTooltip(cachedMode);
}

function removeAllMenus() {
  return new Promise((resolve) => {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function createMenuItem(props) {
  return new Promise((resolve) => {
    chrome.contextMenus.create(props, () => {
      if (!chrome.runtime.lastError) {
        resolve();
        return;
      }
      const update = {};
      if (props.title != null) update.title = props.title;
      if (props.checked != null) update.checked = props.checked;
      if (props.contexts) update.contexts = props.contexts;
      if (props.parentId) update.parentId = props.parentId;
      chrome.contextMenus.update(props.id, update, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    });
  });
}

async function installMenus() {
  await restoreMode();
  await removeAllMenus();
  await createMenuItem({
    id: "grouping_mode",
    title: "Grouping mode",
    contexts: ["action"],
  });
  for (const [id, { title }] of Object.entries(MODES)) {
    await createMenuItem({
      id,
      parentId: "grouping_mode",
      type: "radio",
      title,
      checked: id === cachedMode,
      contexts: ["action"],
    });
  }
}

async function setMode(mode) {
  cachedMode = MODES[mode] ? mode : DEFAULT_MODE;
  modeReady = true;
  await chrome.storage.local.set({ mode: cachedMode });
  await updateTooltip(cachedMode);
}

async function getMode() {
  if (modeReady && MODES[cachedMode]) return cachedMode;
  const { mode } = await chrome.storage.local.get("mode");
  cachedMode = MODES[mode] ? mode : DEFAULT_MODE;
  modeReady = true;
  return cachedMode;
}

async function updateTooltip(mode) {
  const meta = MODES[mode] || MODES[DEFAULT_MODE];
  await chrome.action.setTitle({ title: meta.tooltip });
}

async function groupCurrentWindow(windowId) {
  if (busy) return;
  busy = true;
  let result = "green";

  try {
    const activeMode = await getMode();
    startIconSpin();
    await refreshPersonalWords();

    if (activeMode === "regroup_all") {
      await ungroupWindow(windowId);
    }

    const snapshot = await collectMergeSnapshot(windowId);
    const { existing, ungrouped } = snapshot;
    if (!ungrouped.length || (!existing.length && ungrouped.length < 2)) {
      result = "grey";
      return;
    }
    const groups = mergeIntoExisting(existing, ungrouped, {
      joinExisting: activeMode === "merge_smart",
    });
    await applyMergeGroups(
      windowId,
      groups,
      new Set(ungrouped.map((tab) => tab.id)),
      new Set(existing.map((group) => group.keepId))
    );
  } catch (error) {
    console.error("Group Four failed:", error);
    result = "red";
  } finally {
    await showIconResult(result);
    busy = false;
  }
}

async function refreshPersonalWords() {
  const [{ personalWords: saved = [] }, allTabs] = await Promise.all([
    chrome.storage.local.get("personalWords"),
    chrome.tabs.query({}),
  ]);
  const learned = learnPersonalWords(allTabs.map((tab) => tab.title || ""));
  const words = [...new Set([...saved, ...learned])];
  if (words.length !== saved.length) {
    await chrome.storage.local.set({ personalWords: words });
  }
  setPersonalWords(words);
}

function tabPayload(tab) {
  let host = "";
  try {
    host = new URL(tab.url || "").hostname;
  } catch {
    host = "";
  }
  return {
    id: tab.id,
    title: (tab.title || "").slice(0, 120),
    host,
    url: tab.url || "",
  };
}

function isSkippable(tab) {
  if (tab.pinned) return true;
  if (!tab.id || tab.id === chrome.tabs.TAB_ID_NONE) return true;
  const url = tab.url || "";
  return SKIP_URL_PREFIXES.some((prefix) => url.startsWith(prefix));
}

async function collectMergeSnapshot(windowId) {
  const tabs = (await chrome.tabs.query({ windowId })).filter((tab) => !isSkippable(tab));
  const ungrouped = [];
  const byGroup = new Map();
  for (const tab of tabs) {
    const payload = tabPayload(tab);
    if (tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
      ungrouped.push(payload);
      continue;
    }
    if (!byGroup.has(tab.groupId)) byGroup.set(tab.groupId, []);
    byGroup.get(tab.groupId).push(payload);
  }

  const existing = await Promise.all(
    [...byGroup.entries()].map(async ([keepId, groupTabs]) => {
      const group = await chrome.tabGroups.get(keepId);
      return {
        keepId,
        name: group.title || "",
        color: group.color,
        tabs: groupTabs,
      };
    })
  );
  return { existing, ungrouped };
}

async function ungroupWindow(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const ids = tabs
    .filter(
      (tab) =>
        !isSkippable(tab) && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE
    )
    .map((tab) => tab.id);
  if (ids.length) await chrome.tabs.ungroup(ids);
}

function groupKindName(name) {
  const base = String(name || "")
    .replace(/\s*\(\d+\)\s*$/, "")
    .trim();
  if (base === "Misc") return "misc";
  if (base === "Docs" || base === "Gmail" || base === "YouTube") return "type";
  return "context";
}

function packRank(kind) {
  if (kind === "misc") return 2;
  if (kind === "type") return 1;
  return 0;
}

function groupStyle(group, count) {
  const name =
    String(group.name || "Group")
      .trim()
      .replace(/\s*\(\d+\)\s*$/, "") || "Group";
  const n = Number(count);
  const label = Number.isFinite(n) && n > 0 ? `${name} (${n})` : name;
  return {
    color: COLORS.includes(group.color) ? group.color : "grey",
    title: label.slice(0, 50),
    collapsed: true,
  };
}

async function tabCountInGroup(groupId) {
  try {
    const tabs = await chrome.tabs.query({ groupId });
    return tabs.length;
  } catch {
    return 0;
  }
}

async function applyGroupStyle(groupId, group, fallbackCount) {
  const count = (await tabCountInGroup(groupId)) || fallbackCount || 0;
  try {
    await chrome.tabGroups.update(groupId, groupStyle(group, count));
  } catch (error) {
    console.error("Group Four: tabGroups.update failed", error);
  }
  return count;
}

async function tryGroupTabs(options) {
  try {
    return await chrome.tabs.group(options);
  } catch (error) {
    console.error("Group Four: tabs.group failed", error, options);
    return null;
  }
}

async function applyMergeGroups(windowId, groups, validIds, existingIds) {
  const remaining = new Set(validIds);
  const byId = await loadTabMap(windowId);
  const packed = [];
  for (const group of groups) {
    const requested = [
      ...new Set((group.ids || []).map(Number).filter((id) => remaining.has(id))),
    ];
    const ids = stillEligible(byId, requested, false);
    if (!ids.length) continue;

    const keepId = Number(group.keepId);
    const reuse =
      group.keepId != null && Number.isInteger(keepId) && existingIds.has(keepId);
    if (reuse) {
      const grouped = await tryGroupTabs({ tabIds: ids, groupId: keepId });
      if (grouped == null) continue;
      const size = await applyGroupStyle(keepId, group, ids.length);
      markGrouped(byId, ids, keepId);
      packed.push({
        id: keepId,
        kind: group.kind || groupKindName(group.name),
        size,
      });
      existingIds.delete(keepId);
    } else {
      if (ids.length < 2 && group.name !== "Misc") continue;
      if (!ids.length) continue;
      const groupId = await tryGroupTabs({
        tabIds: ids,
        createProperties: { windowId },
      });
      if (groupId == null) continue;
      const size = await applyGroupStyle(groupId, group, ids.length);
      markGrouped(byId, ids, groupId);
      packed.push({
        id: groupId,
        kind: group.kind || groupKindName(group.name),
        size,
      });
    }
    for (const id of ids) remaining.delete(id);
  }
  await packGroups(packed);
  await orderPackedGroupTabs(packed);
  await revealActiveGroup(windowId);
}

async function loadTabMap(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  return new Map(tabs.map((tab) => [tab.id, tab]));
}

function stillEligible(byId, ids, ungroupedOnly) {
  return ids.filter((id) => {
    const tab = byId.get(id);
    if (!tab || isSkippable(tab)) return false;
    if (ungroupedOnly && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      return false;
    }
    return true;
  });
}

function markGrouped(byId, ids, groupId) {
  for (const id of ids) {
    const tab = byId.get(id);
    if (tab) tab.groupId = groupId;
  }
}

async function packGroups(records) {
  const unique = [];
  const seen = new Set();
  for (const record of records || []) {
    const id = Number.isInteger(record) ? record : record && record.id;
    if (!Number.isInteger(id) || seen.has(id)) continue;
    seen.add(id);
    unique.push({
      id,
      kind: record.kind || groupKindName(record.title || record.name),
      size: Number(record.size) || 0,
    });
  }
  if (!unique.length) return;
  const details = (
    await Promise.all(
      unique.map(async (record) => {
        try {
          const group = await chrome.tabGroups.get(record.id);
          const size = record.size || (await tabCountInGroup(record.id));
          return {
            id: group.id,
            kind: record.kind || groupKindName(group.title),
            size,
          };
        } catch {
          return null;
        }
      })
    )
  ).filter(Boolean);
  details.sort((a, b) => {
    const rank = packRank(a.kind) - packRank(b.kind);
    if (rank) return rank;
    return b.size - a.size;
  });
  for (const group of details) {
    try {
      await chrome.tabGroups.move(group.id, { index: -1 });
    } catch (error) {
      console.error("Group Four: tabGroups.move failed", error);
    }
  }
}

async function orderPackedGroupTabs(records) {
  const seen = new Set();
  for (const record of records || []) {
    const id = Number.isInteger(record) ? record : record && record.id;
    if (!Number.isInteger(id) || seen.has(id)) continue;
    seen.add(id);
    await orderTabsInGroup(id);
  }
}

async function orderTabsInGroup(groupId) {
  let tabs;
  try {
    tabs = await chrome.tabs.query({ groupId });
  } catch (error) {
    console.error("Group Four: tabs.query failed", error);
    return;
  }
  const movable = tabs
    .filter((tab) => !tab.pinned && !isSkippable(tab))
    .sort((a, b) => a.index - b.index);
  if (movable.length < 2) return;
  const ids = orderTabsForViewing(movable.map(tabPayload));
  if (ids.length < 2) return;
  const start = Math.min(...movable.map((tab) => tab.index));
  try {
    await chrome.tabs.move(ids, { index: start });
  } catch (error) {
    console.error("Group Four: tabs.move failed", error);
  }
}

async function revealActiveGroup(windowId) {
  const [active] = await chrome.tabs.query({ windowId, active: true });
  if (!active || active.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return;
  try {
    await chrome.tabGroups.update(active.groupId, { collapsed: false });
  } catch (error) {
    console.error("Group Four: tabGroups.update failed", error);
  }
}

function startIconSpin() {
  if (iconRestoreTimer != null) {
    clearTimeout(iconRestoreTimer);
    iconRestoreTimer = null;
  }
  stopIconSpin(false);
  chrome.action.setBadgeText({ text: "" });
  iconFrame = 0;
  paintIcon(0);
  iconTimer = setInterval(() => {
    iconFrame = (iconFrame + 1) % 4;
    paintIcon(iconFrame);
  }, 150);
}

function stopIconSpin(restore = true) {
  if (iconTimer != null) {
    clearInterval(iconTimer);
    iconTimer = null;
  }
  if (!restore) return;
  chrome.action.setIcon({
    path: {
      16: "icons/icon16.png",
      48: "icons/icon48.png",
      128: "icons/icon128.png",
    },
  });
}

async function showIconResult(result) {
  stopIconSpin(false);
  paintIcon(0, RESULT_BORDERS[result] || RESULT_BORDERS.grey);
  if (iconRestoreTimer != null) clearTimeout(iconRestoreTimer);
  iconRestoreTimer = setTimeout(() => {
    iconRestoreTimer = null;
    stopIconSpin(true);
  }, RESULT_HOLD_MS);
}

function paintIcon(frame, border) {
  chrome.action.setIcon({
    imageData: {
      16: drawIcon(16, frame, border),
      48: drawIcon(48, frame, border),
      128: drawIcon(128, frame, border),
    },
  });
}

function drawIcon(size, frame, border) {
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "rgb(18, 28, 45)";
  ctx.fillRect(0, 0, size, size);
  const pad = Math.max(1, Math.floor(size / 8));
  const gap = Math.max(1, Math.floor(size / 16));
  const inner = size - pad * 2;
  const tile = Math.floor((inner - gap) / 2);
  const positions = [
    [pad, pad],
    [pad + tile + gap, pad],
    [pad + tile + gap, pad + tile + gap],
    [pad, pad + tile + gap],
  ];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = positions[i];
    ctx.fillStyle = ICON_SQUARE_COLORS[(i - frame + 4) % 4];
    ctx.fillRect(x, y, tile, tile);
  }
  if (border) {
    const width = Math.max(2, Math.floor(size / 16));
    ctx.strokeStyle = border;
    ctx.lineWidth = width;
    ctx.strokeRect(width / 2, width / 2, size - width, size - width);
  }
  return ctx.getImageData(0, 0, size, size);
}
