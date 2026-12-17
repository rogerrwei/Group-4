// Cache, batch cancellation, and ungrouped-mode embedding equivalence.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const {
  EMBED_CACHE_LIMIT,
  EMBED_MODEL_ID,
  resetEmbeddingCache,
  rememberEmbedding,
  readEmbedding,
  planEmbedding,
  embedInBatches,
  runEmbedDelivery,
  stageTimingLabel,
  rememberStageTiming,
} = require("../embed-cache");
const { appendSnapshot, removeSentSnapshots, knownSnapshotIds, unseenSnapshots } = require("../snapshot-queue");
const { G, withHost } = require("./candidates/shared");

const problems = [];

function check(label, ok) {
  if (!ok) problems.push(label);
}

function sameVector(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.join(",") === right.join(",");
}

function cacheChecks() {
  resetEmbeddingCache();
  rememberEmbedding(EMBED_MODEL_ID, "alpha", [1, 2]);
  const hit = planEmbedding(["alpha", "alpha", "beta"], EMBED_MODEL_ID);
  check("cache hit count", hit.cacheHits === 2 && hit.misses.length === 1 && hit.misses[0] === "beta");
  const filled = hit.assemble([[9]]);
  check(
    "assemble keeps order",
    filled &&
      sameVector(filled[0], [1, 2]) &&
      sameVector(filled[1], [1, 2]) &&
      sameVector(filled[2], [9])
  );
  const again = planEmbedding(["beta", "alpha"], EMBED_MODEL_ID);
  check("remembered miss is a later hit", again.cacheHits === 2 && again.misses.length === 0);

  const other = planEmbedding(["alpha"], "other-model");
  check("model id isolates the cache", other.cacheHits === 0 && other.misses.length === 1);
  check("other model does not read this vector", readEmbedding("other-model", "alpha") === undefined);

  resetEmbeddingCache();
  for (let index = 0; index < EMBED_CACHE_LIMIT; index += 1) {
    rememberEmbedding(EMBED_MODEL_ID, `t${index}`, [index]);
  }
  readEmbedding(EMBED_MODEL_ID, "t0");
  rememberEmbedding(EMBED_MODEL_ID, "fresh", [7]);
  check("oldest untouched entry is evicted", readEmbedding(EMBED_MODEL_ID, "t1") === undefined);
  check("refreshed entry stays", sameVector(readEmbedding(EMBED_MODEL_ID, "t0"), [0]));
  check("new entry stays", sameVector(readEmbedding(EMBED_MODEL_ID, "fresh"), [7]));
  check("cache stays bounded", readEmbedding(EMBED_MODEL_ID, "t2") !== undefined);

  resetEmbeddingCache();
  const nanPlan = planEmbedding(["bad"], EMBED_MODEL_ID);
  check("NaN is not cached", nanPlan.assemble([[NaN]]) === null && readEmbedding(EMBED_MODEL_ID, "bad") === undefined);
  const infPlan = planEmbedding(["inf"], EMBED_MODEL_ID);
  check(
    "Infinity is not cached",
    infPlan.assemble([[Infinity]]) === null && readEmbedding(EMBED_MODEL_ID, "inf") === undefined
  );
  const emptyPlan = planEmbedding(["empty"], EMBED_MODEL_ID);
  check("empty row is not cached", emptyPlan.assemble([[]]) === null);
  const shortPlan = planEmbedding(["left", "right"], EMBED_MODEL_ID);
  check("uneven width is not cached", shortPlan.assemble([[1, 2], [1]]) === null);
  check("wrong count is not cached", shortPlan.assemble([[1, 2]]) === null && readEmbedding(EMBED_MODEL_ID, "left") === undefined);
  const okPlan = planEmbedding(["ok"], EMBED_MODEL_ID);
  check("finite row is cached", Boolean(okPlan.assemble([[1, 2]])) && sameVector(readEmbedding(EMBED_MODEL_ID, "ok"), [1, 2]));
  check("cache hit label", stageTimingLabel({ cacheMisses: 0, offscreenMs: 40 }) === "cache hit");
  check("cache miss label", stageTimingLabel({ cacheMisses: 5, offscreenMs: 1 }) === "cache miss");
  const stored = rememberStageTiming(
    Array.from({ length: 30 }, (_, index) => index),
    30,
    30
  );
  check("timing history keeps 30", stored.length === 30 && stored[0] === 1 && stored[29] === 30);
}

async function deadlineChecks() {
  let sent = false;
  const expired = await runEmbedDelivery({
    startedAt: 0,
    now: () => 25000,
    limitMs: 25000,
    setup: async () => {},
    send: async () => {
      sent = true;
      return [];
    },
  });
  check("expired before send", expired.sent === false && sent === false && expired.clearOffscreen === false);

  const failed = await runEmbedDelivery({
    startedAt: 0,
    now: () => 1,
    limitMs: 25000,
    setup: async () => {
      throw new Error("setup");
    },
    send: async () => {
      sent = true;
      return [];
    },
  });
  check("setup failure clears offscreen", failed.sent === false && failed.clearOffscreen === true && sent === false);

  let late = false;
  let settled = false;
  const pending = await runEmbedDelivery({
    startedAt: 0,
    now: () => 10,
    limitMs: 25000,
    setup: async () => {
      settled = true;
    },
    isSettled: () => settled,
    send: async () => {
      late = true;
      return [];
    },
  });
  check("settled request is not sent", pending.sent === false && late === false);
}

function queueChecks() {
  const appended = appendSnapshot([{ id: "a" }], { id: "b" }, 40);
  const removed = removeSentSnapshots(appended, ["a"]);
  check("serialized removal keeps the new snapshot", removed.length === 1 && removed[0].id === "b");
  check("lost response keeps both snapshots", appended.map((item) => item.id).join(",") === "a,b");
  let capped = [];
  for (let index = 0; index < 41; index += 1) capped = appendSnapshot(capped, { id: `n${index}` }, 40);
  check("cap drops the oldest", capped.length === 40 && capped[0].id === "n1" && capped[39].id === "n40");
  const ids = knownSnapshotIds('{"id":"a","at":"t","reason":"group"}\nnot json\n');
  const fresh = unseenSnapshots(ids, [
    { id: "a", at: "t", reason: "group" },
    { id: "c", at: "t", reason: "group" },
    { id: "c", at: "t", reason: "group" },
  ]);
  check("collector skips stored ids", fresh.length === 1 && fresh[0].id === "c");
}

async function batchChecks() {
  let calls = 0;
  let threw = false;
  try {
    await embedInBatches(
      ["a", "b", "c"],
      async (chunk) => {
        calls += 1;
        return chunk.map((text) => [text]);
      },
      () => calls >= 1,
      2
    );
  } catch (error) {
    threw = error && error.code === "cancelled";
  }
  check("cancel stops between batches", threw && calls === 1);

  const rows = await embedInBatches(
    ["a", "b", "c"],
    async (chunk) => chunk.map((text) => [text]),
    () => false,
    2
  );
  check(
    "batches keep order",
    rows.length === 3 && rows[0][0] === "a" && rows[1][0] === "b" && rows[2][0] === "c"
  );
}

function signature(groups) {
  return JSON.stringify(
    groups.map((group) => ({
      name: group.name,
      kind: group.kind || "",
      ids: [...(group.ids || [])],
    }))
  );
}

function copyTab(tab, vector) {
  return { ...tab, vector: vector ? vector.slice() : undefined };
}

function splitFixture(fixture) {
  const tabs = withHost(fixture.tabs);
  const activities = (fixture.reference || []).filter(
    (group) => String(group.name || "").trim().toLowerCase() !== "misc" && group.ids.length >= 2
  );
  if (!activities.length) return null;
  const kept = activities[0];
  const existingIds = new Set(kept.ids);
  const existing = [
    {
      keepId: 900000 + kept.ids[0],
      name: kept.name,
      color: "blue",
      tabs: kept.ids.map((id) => copyTab(tabs.find((tab) => tab.id === id))),
    },
  ];
  const ungrouped = tabs.filter((tab) => !existingIds.has(tab.id)).map((tab) => copyTab(tab));
  if (!ungrouped.length) return null;
  return { existing, ungrouped };
}

function stamp(tabs, enabled) {
  return tabs.map((tab) => copyTab(tab, enabled ? [tab.id, 1, 0, 0] : undefined));
}

function mergeChecks() {
  const dir = path.join(__dirname, "fixtures", "synthetic");
  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
  let compared = 0;
  for (const file of files) {
    const fixture = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    const split = splitFixture(fixture);
    if (!split) continue;
    const withExisting = G.mergeIntoExisting(
      split.existing.map((group) => ({ ...group, tabs: stamp(group.tabs, true) })),
      stamp(split.ungrouped, true),
      { joinExisting: false }
    );
    const withoutExisting = G.mergeIntoExisting(
      split.existing.map((group) => ({ ...group, tabs: stamp(group.tabs, false) })),
      stamp(split.ungrouped, true),
      { joinExisting: false }
    );
    compared += 1;
    check(`${file} ignores existing-tab vectors`, signature(withExisting) === signature(withoutExisting));
  }
  check("synthetic fixtures were compared", compared >= 1);
}

function loadBackground(chrome, extras) {
  const context = {
    console,
    URL,
    crypto,
    performance,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    AbortController,
    OffscreenCanvas: class {
      constructor() {}
      getContext() {
        return {
          fillRect() {},
          strokeRect() {},
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 0,
          getImageData() {
            return {};
          },
        };
      }
    },
    fetch: (extras && extras.fetch) || (async () => ({ ok: false })),
    chrome,
  };
  context.globalThis = context;
  vm.createContext(context);
  context.importScripts = (...files) => {
    for (const file of files) {
      const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
      vm.runInContext(source, context);
    }
  };
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8"), context);
  return context;
}

function sessionStore(data) {
  const stored = data || {};
  if (!stored.undoByWindow) stored.undoByWindow = {};
  return {
    stored,
    api: {
      get: async (keys) => {
        if (!keys) return { ...stored };
        if (typeof keys === "string") return { [keys]: stored[keys] };
        if (Array.isArray(keys)) {
          const out = {};
          for (const key of keys) out[key] = stored[key];
          return out;
        }
        return { ...stored };
      },
      set: async (values) => Object.assign(stored, values),
      remove: async (key) => {
        delete stored[key];
      },
    },
  };
}

function mockChrome(tabs, groupImpl) {
  const calls = [];
  const listener = () => {};
  const session = sessionStore();
  const chrome = {
    tabs: {
      TAB_ID_NONE: -1,
      query: async (info) => {
        if (!info) return tabs.slice();
        if (info.active) return tabs.filter((tab) => tab.windowId === (info.windowId || tab.windowId)).slice(0, 1);
        if (info.groupId != null) return tabs.filter((tab) => tab.groupId === info.groupId);
        if (info.windowId != null) return tabs.filter((tab) => tab.windowId === info.windowId);
        return tabs.slice();
      },
      group: async (options) => {
        calls.push(options.tabIds.slice());
        return groupImpl(options);
      },
      move: async () => {},
      ungroup: async () => {},
      create: async () => ({ id: 99 }),
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      get: async (id) => ({ id, title: "" }),
      update: async () => {},
      move: async () => {},
      query: async () => [],
    },
    storage: {
      local: {
        get: async () => ({ tabLog: [] }),
        set: async () => {},
      },
      session: session.api,
      onChanged: { addListener: listener },
    },
    alarms: { create: async () => {}, clear: async () => {}, onAlarm: { addListener: listener } },
    runtime: {
      onInstalled: { addListener: listener },
      onStartup: { addListener: listener },
      onMessage: { addListener: listener },
      getContexts: async () => [],
      getURL: (path) => "chrome-extension://group-four/" + path,
      lastError: null,
    },
    contextMenus: {
      onClicked: { addListener: listener },
      removeAll: (_cb) => {},
      create: () => {},
      update: (_id, _props, cb) => {
        if (cb) cb();
      },
    },
    action: {
      onClicked: { addListener: listener },
      setBadgeText: () => {},
      setIcon: () => {},
      setTitle: async () => {},
      setPopup: async () => {},
      openPopup: async () => {},
    },
    windows: {
      get: async () => ({ incognito: false }),
      getAll: async () => [],
      create: async (info) => ({ id: 50, ...info }),
      update: async (id, info) => ({ id, ...info }),
    },
    offscreen: { createDocument: async () => {} },
  };
  return { chrome, calls, stored: session.stored };
}

function plainTab(id, groupId) {
  return {
    id,
    groupId,
    pinned: false,
    url: "https://example.com/" + id,
    windowId: 1,
    index: id,
  };
}

function privacyChrome(stored, tabs) {
  const listener = () => {};
  let alarm = false;
  const chrome = {
    tabs: {
      TAB_ID_NONE: -1,
      query: async () => tabs,
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      query: async () => [],
    },
    storage: {
      local: {
        get: async (keys) => {
          if (typeof keys === "string") return { [keys]: stored[keys] };
          if (Array.isArray(keys)) {
            const out = {};
            for (const key of keys) out[key] = stored[key];
            return out;
          }
          return { ...stored };
        },
        set: async (values) => Object.assign(stored, values),
      },
      session: sessionStore(stored).api,
      onChanged: { addListener: listener },
    },
    alarms: {
      create: async () => {
        alarm = true;
      },
      clear: async () => {
        alarm = false;
      },
      onAlarm: { addListener: listener },
    },
    runtime: {
      onInstalled: { addListener: listener },
      onStartup: { addListener: listener },
      onMessage: { addListener: listener },
      getContexts: async () => [],
      lastError: null,
    },
    contextMenus: {
      onClicked: { addListener: listener },
      removeAll: () => {},
      create: () => {},
      update: (_id, _props, cb) => {
        if (cb) cb();
      },
    },
    action: {
      onClicked: { addListener: listener },
      setBadgeText: () => {},
      setIcon: () => {},
      setTitle: async () => {},
      setPopup: async () => {},
      openPopup: async () => {},
    },
    windows: { get: async () => ({ incognito: false }), getAll: async () => [] },
    offscreen: { createDocument: async () => {} },
  };
  return {
    chrome,
    alarmOn() {
      return alarm;
    },
  };
}

async function privacyChecks() {
  const stored = { diagnostics: false, tabLog: [{ id: "old" }], personalWords: [] };
  const tabs = [
    {
      id: 1,
      title: "secret notes secret@example.com",
      url: "https://example.com/private?token=abc#frag",
      incognito: true,
      windowId: 1,
      pinned: false,
      groupId: -1,
    },
    {
      id: 2,
      title: "guitar notes guitar@example.com",
      url: "https://example.com/lesson?q=1",
      incognito: false,
      windowId: 1,
      pinned: false,
      groupId: -1,
    },
  ];
  let fetches = 0;
  const harness = privacyChrome(stored, tabs);
  const ctx = loadBackground(harness.chrome, {
    fetch: async () => {
      fetches += 1;
      return { ok: true };
    },
  });
  await ctx.syncTabLogAlarm();
  check("the snapshot alarm stays off", harness.alarmOn() === false);
  await ctx.refreshPersonalWords();
  check(
    "incognito titles are not learned",
    stored.personalWords.includes("guitar") && !stored.personalWords.includes("secret")
  );
  await ctx.persistSnapshot({
    id: "new",
    at: "2026-12-14T00:00:00.000Z",
    reason: "group",
    windows: [],
    groups: [],
  });
  await ctx.flushTabLog();
  check(
    "snapshots stay on this computer until diagnostics are on",
    stored.tabLog.length === 1 && stored.tabLog[0].id === "old" && fetches === 0
  );
  stored.diagnostics = true;
  await ctx.syncTabLogAlarm();
  check("opting in starts the snapshot alarm", harness.alarmOn() === true);
  const captured = await ctx.captureWindow(1);
  check(
    "stored addresses drop the query string",
    captured.tabs.length === 2 &&
      captured.tabs.every((tab) => !tab.url.includes("?") && !tab.url.includes("token") && !tab.url.includes("#")) &&
      captured.tabs[1].url === "https://example.com/lesson"
  );
  await ctx.persistSnapshot({
    id: "kept",
    at: "2026-12-14T00:00:01.000Z",
    reason: "group",
    windows: [],
    groups: [],
  });
  check("opting in stores a snapshot", stored.tabLog.some((row) => row.id === "kept"));
  await ctx.flushTabLog();
  check("opting in sends the stored snapshots", fetches === 1 && stored.tabLog.length === 0);
}

async function busyWindowChecks() {
  const none = -1;
  const two = mockChrome(
    [
      plainTab(1, none),
      plainTab(2, none),
      { ...plainTab(11, none), windowId: 2 },
      { ...plainTab(12, none), windowId: 2 },
    ],
    async () => 41
  );
  const ctx = loadBackground(two.chrome);
  ctx.setWindowBusy(1, true);
  check("a busy window does not busy the other", ctx.windowBusy(1) === true && ctx.windowBusy(2) === false);
  const blocked = await ctx.groupCurrentWindow(1);
  check("grouping waits on the same window", blocked.result === "busy");
  const other = await ctx.groupCurrentWindow(2);
  check("the other window can still group", other.result !== "busy");
}

async function actionPopupChecks() {
  function actionChrome(stored) {
    const popups = [];
    const created = [];
    const windows = [];
    const focused = [];
    const localSets = [];
    const harness = mockChrome([], async () => 1);
    harness.chrome.storage.local.get = async (keys) => {
      if (typeof keys === "string") return { [keys]: stored[keys] };
      if (Array.isArray(keys)) {
        const out = {};
        for (const key of keys) out[key] = stored[key];
        return out;
      }
      return { ...stored };
    };
    harness.chrome.storage.local.set = async (values) => {
      localSets.push({ ...values });
      Object.assign(stored, values);
    };
    harness.chrome.action.setPopup = async (info) => {
      popups.push(info.popup);
    };
    harness.chrome.tabs.create = async (info) => {
      created.push(info.url);
      return { id: 99, url: info.url };
    };
    harness.chrome.windows.getAll = async () => windows.slice();
    harness.chrome.windows.create = async (info) => {
      const win = {
        id: 50 + windows.length,
        type: info.type || "normal",
        tabs: [{ url: Array.isArray(info.url) ? info.url[0] : info.url }],
      };
      windows.push(win);
      return win;
    };
    harness.chrome.windows.update = async (id, info) => {
      focused.push({ id, ...info });
      return { id, ...info };
    };
    harness.chrome.action.openPopup = async () => {
      throw new Error("openPopup should not run");
    };
    return { chrome: harness.chrome, popups, created, windows, focused, localSets };
  }

  const absent = actionChrome({});
  const ctxAbsent = loadBackground(absent.chrome);
  await ctxAbsent.syncActionPopup();
  check("toolbar click attaches no popup", absent.popups.at(-1) === "");

  const leftover = actionChrome({ clickToGroup: false });
  const ctxLeftover = loadBackground(leftover.chrome);
  await ctxLeftover.syncActionPopup();
  check("old clickToGroup false no longer attaches a popup", leftover.popups.at(-1) === "");

  const open = actionChrome({});
  const ctxOpen = loadBackground(open.chrome);
  open.popups.length = 0;
  open.created.length = 0;
  await ctxOpen.openControls();
  check(
    "open controls opens a settings window",
    open.windows.length === 1 &&
      open.windows[0].type === "popup" &&
      open.windows[0].tabs[0].url === "chrome-extension://group-four/popup.html"
  );
  check("open controls does not open a tab", open.created.length === 0);
  check("open controls does not attach the toolbar popup", open.popups.length === 0);

  await ctxOpen.openControls();
  check("open controls reuses the existing window", open.windows.length === 1 && open.focused.at(-1).focused === true);

  const regroup = actionChrome({ mode: "regroup_all" });
  const ctxRegroup = loadBackground(regroup.chrome);
  regroup.popups.length = 0;
  regroup.created.length = 0;
  await ctxRegroup.handleToolbarClick({ id: 1, windowId: 1 });
  check("regroup click does not persist a popup", regroup.popups.at(-1) === "" || regroup.popups.length === 0);
  check("regroup click does not open the panel", regroup.created.length === 0 && regroup.windows.length === 0);
}

async function applyChecks() {
  const none = -1;
  const allFail = mockChrome(
    [plainTab(1, none), plainTab(2, none), plainTab(3, none), plainTab(4, none)],
    async () => {
      throw new Error("group failed");
    }
  );
  const failed = loadBackground(allFail.chrome);
  const noneCreated = await failed.applyMergeGroups(
    1,
    [
      { name: "One", ids: [1, 2] },
      { name: "Two", ids: [3, 4] },
    ],
    new Set([1, 2, 3, 4]),
    new Set(),
    true
  );
  check(
    "every group rejection is a failure",
    noneCreated.requested === 2 && noneCreated.created === 0 && noneCreated.groups.length === 0
  );

  let calls = 0;
  const partial = mockChrome(
    [plainTab(1, none), plainTab(2, none), plainTab(3, none), plainTab(4, none)],
    async () => {
      calls += 1;
      if (calls === 2) throw new Error("group failed");
      return 40 + calls;
    }
  );
  const mixed = loadBackground(partial.chrome);
  const oneCreated = await mixed.applyMergeGroups(
    1,
    [
      { name: "One", ids: [1, 2] },
      { name: "Two", ids: [3, 4] },
    ],
    new Set([1, 2, 3, 4]),
    new Set(),
    true
  );
  check(
    "one rejection among several is a failure",
    oneCreated.requested === 2 && oneCreated.created === 1 && oneCreated.groups.length === 1 && oneCreated.groups[0].ids.join(",") === "1,2"
  );

  const manual = mockChrome([plainTab(1, 77), plainTab(2, none)], async () => 9);
  const protectedRun = loadBackground(manual.chrome);
  const leftAlone = await protectedRun.applyMergeGroups(
    1,
    [{ name: "Topic", ids: [1, 2] }],
    new Set([1, 2]),
    new Set(),
    true
  );
  check(
    "a tab grouped during the wait stays put",
    manual.calls.length === 0 && leftAlone.requested === 0 && leftAlone.created === 0
  );
}

async function main() {
  cacheChecks();
  await deadlineChecks();
  queueChecks();
  await batchChecks();
  await applyChecks();
  await privacyChecks();
  await busyWindowChecks();
  await actionPopupChecks();
  mergeChecks();
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("ok runtime checks");
}

main();
