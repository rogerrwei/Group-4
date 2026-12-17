importScripts("group.js", "embed-cache.js", "snapshot-queue.js");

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
const busyWindows = new Set();
let cachedMode = DEFAULT_MODE;
let modeReady = false;

const RESULT_HOLD_MS = 700;
const TAB_LOG_ALARM = "tab-log";
const TAB_LOG_URL = "http://127.0.0.1:47321/v1/snapshots";
const TAB_LOG_LIMIT = 40;
const FLUSH_TIMEOUT_MS = 1500;

let logChain = Promise.resolve();

const RESULT_BORDERS = {
  green: "rgb(22, 163, 74)",
  red: "rgb(192, 57, 43)",
  grey: "rgb(107, 114, 128)",
};

chrome.runtime.onInstalled.addListener(() => {
  void setupMenus();
  void syncTabLogAlarm();
  void syncActionPopup();
});

chrome.runtime.onStartup.addListener(() => {
  void restoreMode();
  void syncTabLogAlarm();
  void syncActionPopup();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.diagnostics) void syncTabLogAlarm();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TAB_LOG_ALARM) void captureTimerSnapshot();
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId === "open_panel") {
    await openControls();
    return;
  }
  if (!MODES[info.menuItemId]) return;
  await setMode(info.menuItemId);
});

chrome.action.onClicked.addListener(async (tab) => {
  await handleToolbarClick(tab);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return;
  if (message.type === "group-four-state") {
    void replyState().then(sendResponse);
    return true;
  }
  if (message.type === "group-four-group") {
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || tab.windowId == null) {
        sendResponse({
          result: "red",
          message: "Open a window with tabs, then group again.",
        });
        return;
      }
      sendResponse(await groupCurrentWindow(tab.windowId));
    })();
    return true;
  }
  if (message.type === "group-four-prefs") {
    void applyPanelPrefs(message.prefs).then(sendResponse);
    return true;
  }
  if (message.type === "group-four-sync-popup") {
    void syncActionPopup().then(() => sendResponse({ ok: true }));
    return true;
  }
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
    id: "open_panel",
    title: "Open Group Four controls",
    contexts: ["action"],
  });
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
  for (const id of Object.keys(MODES)) {
    chrome.contextMenus.update(id, { checked: id === cachedMode }, () => {
      void chrome.runtime.lastError;
    });
  }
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

function elapsed(start) {
  return Math.round(performance.now() - start);
}

async function stageTimingEnabled() {
  try {
    const { stageTiming } = await chrome.storage.local.get("stageTiming");
    return Boolean(stageTiming);
  } catch {
    return false;
  }
}

function windowBusy(windowId) {
  return busyWindows.has(Number(windowId));
}

function setWindowBusy(windowId, on) {
  const id = Number(windowId);
  if (!Number.isInteger(id)) return;
  if (on) busyWindows.add(id);
  else busyWindows.delete(id);
}

async function fireTestHook(name, detail) {
  const hooks = globalThis.groupFourTestHooks;
  if (!hooks || typeof hooks[name] !== "function") return;
  await hooks[name](detail);
}

async function groupCurrentWindow(windowId) {
  if (windowBusy(windowId)) {
    const message = "Grouping is already running in this window.";
    await chrome.action.setTitle({ title: toolbarTitle(message) });
    return {
      result: "busy",
      message,
    };
  }
  setWindowBusy(windowId, true);
  startIconSpin();
  let result = "green";
  let before = null;
  let produced = null;
  let applied = null;
  let privateWindow = false;
  let activeMode = DEFAULT_MODE;
  const timingOn = await stageTimingEnabled();
  const totalStart = performance.now();
  const marks = {
    mode: "",
    tabCount: 0,
    captureMs: 0,
    offscreenMs: 0,
    embedMs: 0,
    cacheHits: 0,
    cacheMisses: 0,
    fallback: false,
    clusterMs: 0,
    applyMs: 0,
    persistMs: 0,
  };

  try {
    const win = await chrome.windows.get(windowId);
    privateWindow = Boolean(win && win.incognito);
    const captureStart = performance.now();
    before = await captureWindow(windowId);
    marks.captureMs = elapsed(captureStart);
    activeMode = await getMode();
    marks.mode = activeMode;
    await refreshPersonalWords();

    const snapshot = await collectMergeSnapshot(windowId);
    let { existing, ungrouped } = snapshot;
    const existingTabs = existing.flatMap((group) => group.tabs);
    marks.tabCount = existingTabs.length + ungrouped.length;
    if (activeMode === "regroup_all") {
      ungrouped = existingTabs.concat(ungrouped);
      existing = [];
    }
    if (!ungrouped.length || (!existing.length && ungrouped.length < 2)) {
      result = "grey";
    } else {
      const toEmbed =
        activeMode === "ungrouped_only" ? ungrouped : [...existingTabs, ...ungrouped];
      const embedStats = await attachEmbeddings(toEmbed);
      marks.offscreenMs = embedStats.offscreenMs;
      marks.embedMs = embedStats.embedMs;
      marks.cacheHits = embedStats.cacheHits;
      marks.cacheMisses = embedStats.cacheMisses;
      marks.fallback = embedStats.fallback;
      const clusterStart = performance.now();
      const groups = mergeIntoExisting(existing, ungrouped, {
        joinExisting: activeMode === "merge_smart",
      });
      marks.clusterMs = elapsed(clusterStart);
      const applyStart = performance.now();
      const prefs = await groupingPrefs();
      applied = await applyMergeGroups(
        windowId,
        groups,
        new Set(ungrouped.map((tab) => tab.id)),
        new Set(existing.map((group) => group.keepId)),
        activeMode !== "regroup_all",
        prefs
      );
      produced = applied.groups;
      if (applied.requested > applied.created) result = "red";
      marks.applyMs = elapsed(applyStart);
    }
  } catch (error) {
    console.error("Group Four failed:", error);
    result = "red";
  } finally {
    const persistStart = performance.now();
    try {
      if (before && !privateWindow) {
        await persistSnapshot({
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          reason: "group",
          result,
          windows: [before],
          groups: produced,
        });
      }
    } catch (error) {
      console.error("Group Four snapshot failed:", error);
    }
    marks.persistMs = elapsed(persistStart);
    const message = outcomeMessage({
      result,
      applied,
      fallback: marks.fallback,
      mode: activeMode,
    });
    try {
      await showIconResult(result);
      await chrome.action.setTitle({ title: toolbarTitle(message) });
    } catch (error) {
      console.error("Group Four icon update failed:", error);
    } finally {
      setWindowBusy(windowId, false);
    }
    scheduleFlush();
    if (timingOn) {
      const row = {
        mode: marks.mode,
        tabCount: marks.tabCount,
        captureMs: marks.captureMs,
        offscreenMs: marks.offscreenMs,
        embedMs: marks.embedMs,
        cacheHits: marks.cacheHits,
        cacheMisses: marks.cacheMisses,
        fallback: marks.fallback,
        clusterMs: marks.clusterMs,
        applyMs: marks.applyMs,
        persistMs: marks.persistMs,
        totalMs: elapsed(totalStart),
      };
      console.info("Group Four timing", row);
      try {
        await recordStageTiming(row);
      } catch (error) {
        console.error("Group Four timing store failed:", error);
      }
    }
  }
  return {
    result,
    message: outcomeMessage({
      result,
      applied,
      fallback: marks.fallback,
      mode: activeMode,
    }),
    fallback: marks.fallback,
  };
}

async function refreshPersonalWords() {
  const [{ personalWords: saved = [] }, allTabs] = await Promise.all([
    chrome.storage.local.get("personalWords"),
    chrome.tabs.query({}),
  ]);
  const learned = learnPersonalWords(
    allTabs.filter((tab) => !tab.incognito).map((tab) => tab.title || "")
  );
  const words = [...new Set([...saved, ...learned])];
  if (words.length !== saved.length) {
    await chrome.storage.local.set({ personalWords: words });
  }
  setPersonalWords(words);
}

const EMBED_TIMEOUT_MS = 25000;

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
    text: embeddingText(tab),
  };
}

let offscreenPromise = null;

function ensureOffscreen() {
  if (!offscreenPromise) {
    offscreenPromise = openOffscreen().catch((error) => {
      offscreenPromise = null;
      throw error;
    });
  }
  return offscreenPromise;
}

async function openOffscreen() {
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [url],
  });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["WORKERS"],
    justification: "Run the local tab embedding model.",
  });
}

function embedTexts(texts, startedAt, stats) {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let settled = false;
    let sent = false;
    let timer = null;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      if (timer != null) clearTimeout(timer);
      settle(value);
    };
    if (!maySendEmbed(startedAt, performance.now(), EMBED_TIMEOUT_MS, false)) {
      finish(reject, new Error("embedding timed out"));
      return;
    }
    const remaining = EMBED_TIMEOUT_MS - (performance.now() - startedAt);
    timer = setTimeout(() => {
      if (!sent) offscreenPromise = null;
      try {
        chrome.runtime.sendMessage({ type: "group-four-embed-cancel", id }, () => {
          void chrome.runtime.lastError;
        });
      } catch {
        // The offscreen document may already be gone.
      }
      finish(reject, new Error("embedding timed out"));
    }, Math.max(0, remaining));
    const offscreenStart = performance.now();
    runEmbedDelivery({
      startedAt,
      now: () => performance.now(),
      limitMs: EMBED_TIMEOUT_MS,
      isSettled: () => settled,
      setup: () => ensureOffscreen(),
      send: () =>
        new Promise((resolveSend, rejectSend) => {
          sent = true;
          if (stats) stats.offscreenMs = elapsed(offscreenStart);
          chrome.runtime.sendMessage({ type: "group-four-embed", id, texts }, (response) => {
            const lastError = chrome.runtime.lastError;
            if (lastError) {
              offscreenPromise = null;
              rejectSend(new Error(lastError.message));
              return;
            }
            if (!response || !response.ok || !Array.isArray(response.vectors)) {
              rejectSend(new Error((response && response.error) || "embedding failed"));
              return;
            }
            resolveSend(response.vectors);
          });
        }),
    }).then(
      (outcome) => {
        if (outcome.clearOffscreen) offscreenPromise = null;
        if (!outcome.sent) {
          finish(reject, outcome.error || new Error("embedding timed out"));
          return;
        }
        finish(resolve, outcome.vectors);
      },
      (error) => {
        offscreenPromise = null;
        finish(reject, error);
      }
    );
  });
}

async function attachEmbeddings(tabs) {
  const stats = {
    offscreenMs: 0,
    embedMs: 0,
    cacheHits: 0,
    cacheMisses: 0,
    fallback: false,
  };
  if (!tabs.length) return stats;
  const texts = tabs.map((tab) => tab.text || embeddingText(tab));
  const plan = planEmbedding(texts, EMBED_MODEL_ID);
  stats.cacheHits = plan.cacheHits;
  stats.cacheMisses = plan.misses.length;
  try {
    let inferred = [];
    if (plan.misses.length) {
      const startedAt = performance.now();
      inferred = await embedTexts(plan.misses, startedAt, stats);
      stats.embedMs = Math.max(0, elapsed(startedAt) - stats.offscreenMs);
    }
    const vectors = plan.assemble(inferred);
    if (!vectors || !vectorsReady(vectors, tabs.length)) {
      stats.fallback = true;
      return stats;
    }
    tabs.forEach((tab, index) => {
      tab.vector = vectors[index];
    });
  } catch (error) {
    stats.fallback = true;
    console.warn("Group Four embeddings unavailable:", error);
  }
  return stats;
}

function isLoggable(tab) {
  if (!tab || !tab.id || tab.id === chrome.tabs.TAB_ID_NONE) return false;
  const url = tab.url || "";
  return !SKIP_URL_PREFIXES.some((prefix) => url.startsWith(prefix));
}

function loggedUrl(raw) {
  try {
    const url = new URL(raw || "");
    return `${url.origin}${url.pathname}`;
  } catch {
    return "";
  }
}

async function captureWindow(windowId) {
  const [tabs, groups] = await Promise.all([
    chrome.tabs.query({ windowId }),
    chrome.tabGroups.query({ windowId }),
  ]);
  const titles = new Map(groups.map((group) => [group.id, group.title || ""]));
  return {
    id: windowId,
    tabs: tabs.filter(isLoggable).map((tab) => ({
      id: tab.id,
      title: (tab.title || "").slice(0, 300),
      url: loggedUrl(tab.url || ""),
      pinned: Boolean(tab.pinned),
      groupTitle:
        tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE
          ? ""
          : titles.get(tab.groupId) || "",
    })),
  };
}

function toolbarTitle(message) {
  const text = String(message || "Group Four");
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function outcomeMessage({ result, applied, fallback, mode }) {
  if (result === "busy") return "Grouping is already running in this window.";
  if (result === "grey") {
    if (mode === "ungrouped_only") return "There are no ungrouped tabs to group.";
    return "There are not enough tabs to group.";
  }
  const created = applied ? applied.created : 0;
  const requested = applied ? applied.requested : 0;
  if (result === "red" && created === 0) {
    return "Grouping failed. The tabs stayed as they were.";
  }
  if (result === "red") {
    return `Created ${created} of ${requested} groups. Some tabs could not be grouped.`;
  }
  let text =
    created === 1 ? "Created 1 group." : `Created ${created} groups.`;
  if (fallback) text += " The model was unavailable, so this used titles and sites.";
  return text;
}

async function groupingPrefs() {
  const stored = await chrome.storage.local.get(["reorderTabs", "collapseGroups"]);
  return {
    reorderTabs: stored.reorderTabs !== false,
    collapseGroups: stored.collapseGroups !== false,
  };
}

async function replyState() {
  let grouped = 0;
  let ungrouped = 0;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.windowId != null) {
      const tabs = await chrome.tabs.query({ windowId: tab.windowId });
      for (const item of tabs) {
        if (isSkippable(item)) continue;
        if (item.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) ungrouped += 1;
        else grouped += 1;
      }
    }
  } catch {
    grouped = 0;
    ungrouped = 0;
  }
  const [mode, prefs] = await Promise.all([getMode(), groupingPrefs()]);
  return {
    mode,
    reorderTabs: prefs.reorderTabs,
    collapseGroups: prefs.collapseGroups,
    grouped,
    ungrouped,
  };
}

async function applyPanelPrefs(prefs) {
  const next = prefs || {};
  const stored = {};
  if (typeof next.reorderTabs === "boolean") stored.reorderTabs = next.reorderTabs;
  if (typeof next.collapseGroups === "boolean") stored.collapseGroups = next.collapseGroups;
  if (Object.keys(stored).length) await chrome.storage.local.set(stored);
  if (next.mode && MODES[next.mode]) await setMode(next.mode);
  return { ok: true };
}

async function syncActionPopup() {
  await chrome.action.setPopup({ popup: "" });
}

async function handleToolbarClick(tab) {
  if (!tab || tab.windowId == null) {
    await chrome.action.setTitle({ title: "Open a window with tabs, then group again." });
    return { result: "red", message: "Open a window with tabs, then group again." };
  }
  return groupCurrentWindow(tab.windowId);
}

async function openControls() {
  const url = chrome.runtime.getURL("popup.html");
  try {
    const windows = await chrome.windows.getAll({ populate: true, windowTypes: ["popup"] });
    const existing = windows.find((win) =>
      (win.tabs || []).some((tab) => tab.url === url)
    );
    if (existing) {
      await chrome.windows.update(existing.id, { focused: true });
      return { opened: true };
    }
    await chrome.windows.create({
      url,
      type: "popup",
      focused: true,
      width: 400,
      height: 580,
    });
    return { opened: true };
  } catch (error) {
    console.error("Group Four controls window failed:", error);
    await chrome.action.setTitle({ title: "Could not open Group Four controls." });
    return { opened: false };
  }
}

async function diagnosticsEnabled() {
  const { diagnostics } = await chrome.storage.local.get("diagnostics");
  return diagnostics === true;
}

async function captureTimerSnapshot() {
  if (!(await diagnosticsEnabled())) return;
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
  const captured = [];
  for (const win of windows) {
    if (win.incognito) continue;
    captured.push({ ...(await captureWindow(win.id)), focused: Boolean(win.focused) });
  }
  if (!captured.some((win) => win.tabs.length)) return;
  await enqueueSnapshot({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    reason: "timer",
    windows: captured,
    groups: null,
  });
}

async function syncTabLogAlarm() {
  if (await diagnosticsEnabled()) {
    await chrome.alarms.create(TAB_LOG_ALARM, { periodInMinutes: 15 });
    return;
  }
  await chrome.alarms.clear(TAB_LOG_ALARM);
}

function enqueueLog(task) {
  const run = logChain.then(task, task);
  logChain = run.then(
    () => {},
    () => {}
  );
  return run;
}

async function persistSnapshot(snapshot) {
  if (!(await diagnosticsEnabled())) return;
  await enqueueLog(async () => {
    if (!(await diagnosticsEnabled())) return;
    const { tabLog = [] } = await chrome.storage.local.get("tabLog");
    await chrome.storage.local.set({
      tabLog: appendSnapshot(tabLog, snapshot, TAB_LOG_LIMIT),
    });
  });
}

function scheduleFlush() {
  enqueueLog(async () => {
    if (!(await diagnosticsEnabled())) return;
    await flushTabLog();
  });
}

async function enqueueSnapshot(snapshot) {
  await persistSnapshot(snapshot);
  scheduleFlush();
}

async function recordStageTiming(row) {
  const { stageTimings = [] } = await chrome.storage.local.get("stageTimings");
  await chrome.storage.local.set({
    stageTimings: rememberStageTiming(stageTimings, row, STAGE_TIMING_LIMIT),
  });
}

function abortAfter(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    done() {
      clearTimeout(timer);
    },
  };
}

async function flushTabLog() {
  if (!(await diagnosticsEnabled())) return;
  const { tabLog = [] } = await chrome.storage.local.get("tabLog");
  if (!tabLog.length) return;
  const abort = abortAfter(FLUSH_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(TAB_LOG_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-group-four-log": "local",
      },
      body: JSON.stringify({ snapshots: tabLog }),
      signal: abort.signal,
    });
  } catch {
    return;
  } finally {
    abort.done();
  }
  if (!response.ok) return;
  const sentIds = tabLog.map((snapshot) => snapshot.id);
  const { tabLog: current = [] } = await chrome.storage.local.get("tabLog");
  await chrome.storage.local.set({
    tabLog: removeSentSnapshots(current, sentIds),
  });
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

function groupStyle(group, count, collapseGroups) {
  const name =
    String(group.name || "Group")
      .trim()
      .replace(/\s*\(\d+\)\s*$/, "") || "Group";
  const n = Number(count);
  const label = Number.isFinite(n) && n > 0 ? `${name} (${n})` : name;
  return {
    color: COLORS.includes(group.color) ? group.color : "grey",
    title: label.slice(0, 50),
    collapsed: collapseGroups !== false,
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

async function applyGroupStyle(groupId, group, fallbackCount, collapseGroups) {
  await fireTestHook("duringStyle", { groupId });
  const count = (await tabCountInGroup(groupId)) || fallbackCount || 0;
  try {
    await chrome.tabGroups.update(groupId, groupStyle(group, count, collapseGroups));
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

async function applyMergeGroups(windowId, groups, validIds, existingIds, protectManual, prefs) {
  await fireTestHook("beforeFirstGroup", { windowId });
  const collapseGroups = !prefs || prefs.collapseGroups !== false;
  const reorderTabs = !prefs || prefs.reorderTabs !== false;
  const remaining = new Set(validIds);
  const byId = await loadTabMap(windowId);
  const packed = [];
  const applied = [];
  let requested = 0;
  let created = 0;
  for (const group of groups) {
    const wanted = [
      ...new Set((group.ids || []).map(Number).filter((id) => remaining.has(id))),
    ];
    const ids = stillEligible(byId, wanted, protectManual);
    if (!ids.length) continue;

    const keepId = Number(group.keepId);
    const reuse =
      group.keepId != null && Number.isInteger(keepId) && existingIds.has(keepId);
    if (!reuse && ids.length < 2 && group.name !== "Misc") continue;

    requested += 1;
    const groupId = reuse
      ? await tryGroupTabs({ tabIds: ids, groupId: keepId })
      : await tryGroupTabs({ tabIds: ids, createProperties: { windowId } });
    if (groupId == null) continue;
    created += 1;
    if (created === 1) await fireTestHook("afterFirstGroup", { windowId, created });
    const storedId = reuse ? keepId : groupId;
    const size = await applyGroupStyle(storedId, group, ids.length, collapseGroups);
    markGrouped(byId, ids, storedId);
    packed.push({
      id: storedId,
      kind: group.kind || groupKindName(group.name),
      size,
    });
    applied.push({
      name: group.name,
      kind: group.kind || "",
      ids: [...ids],
    });
    if (reuse) existingIds.delete(keepId);
    for (const id of ids) remaining.delete(id);
  }
  if (reorderTabs) {
    await packGroups(packed);
    await orderPackedGroupTabs(packed);
  }
  await revealActiveGroup(windowId);
  return { requested, created, groups: applied };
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
    await fireTestHook("duringMove", { id: group.id });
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
  await fireTestHook("duringReveal", { windowId });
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
  void chrome.action.setTitle({ title: "Group Four is grouping this window." });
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

void syncTabLogAlarm();
void syncActionPopup();
