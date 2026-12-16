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
    windows: { get: async () => ({ incognito: false }) },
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

function undoPlanChecks(ctx) {
  const saved = {
    windowId: 1,
    tabs: [
      { id: 1, index: 0, pinned: false, groupId: null },
      { id: 2, index: 1, pinned: false, groupId: 9 },
      { id: 3, index: 2, pinned: false, groupId: 9 },
      { id: 4, index: 3, pinned: true, groupId: null },
    ],
    groups: [{ id: 9, title: "School", color: "blue", collapsed: true }],
  };
  const live = new Map([
    [1, { id: 1, windowId: 1 }],
    [2, { id: 2, windowId: 1 }],
    [3, { id: 3, windowId: 2 }],
  ]);
  const plan = ctx.planUndo(saved, live);
  check("undo leaves closed and moved tabs alone", plan.missing === 1 && plan.moved === 1);
  check("undo ungroups tabs that were loose", plan.ungroup.join(",") === "1");
  check(
    "undo restores the group that is still in the window",
    plan.groups.length === 1 && plan.groups[0].tabIds.join(",") === "2" && plan.groups[0].title === "School" && plan.groups[0].collapsed === true
  );
  check(
    "undo orders unpinned tabs and skips pinned ones",
    plan.order.map((tab) => tab.id).join(",") === "1,2"
  );
}

async function undoApplyChecks() {
  const removed = [];
  const created = [];
  const grouped = [];
  const ungrouped = [];
  const listener = () => {};
  const stored = {
    undoByWindow: {
      1: {
        windowId: 1,
        opId: "op-1",
        state: "completed",
        mutated: true,
        layout: {
          windowId: 1,
          tabs: [
            { id: 1, index: 0, pinned: false, groupId: null },
            { id: 2, index: 1, pinned: false, groupId: 9 },
          ],
          groups: [{ id: 9, title: "School", color: "blue", collapsed: true }],
        },
      },
    },
  };
  const chrome = {
    tabs: {
      TAB_ID_NONE: -1,
      query: async () => [
        { id: 1, windowId: 1, index: 4, pinned: false, groupId: 3 },
        { id: 2, windowId: 1, index: 5, pinned: false, groupId: 3 },
      ],
      ungroup: async (ids) => {
        ungrouped.push(ids.slice());
      },
      group: async (options) => {
        grouped.push(options);
        return options.groupId || 40;
      },
      move: async () => {},
      remove: async (ids) => {
        removed.push(ids);
      },
      create: async (options) => {
        created.push(options);
        return { id: 99 };
      },
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      get: async (id) => {
        if (id === 9) return { id, title: "School", color: "blue", collapsed: true };
        throw new Error("missing group");
      },
      update: async () => {},
      query: async () => [],
    },
    storage: {
      local: {
        get: async (keys) => {
          if (typeof keys === "string") return { [keys]: stored[keys] };
          return {};
        },
        set: async () => {},
      },
      session: {
        get: async (keys) => {
          if (typeof keys === "string") return { [keys]: stored[keys] };
          return { undoByWindow: stored.undoByWindow };
        },
        remove: async (key) => {
          delete stored[key];
        },
        set: async (values) => Object.assign(stored, values),
      },
      onChanged: { addListener: listener },
    },
    alarms: { create: async () => {}, clear: async () => {}, onAlarm: { addListener: listener } },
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
    windows: { get: async () => ({ incognito: false }) },
    offscreen: { createDocument: async () => {} },
  };
  const ctx = loadBackground(chrome);
  const result = await ctx.undoLastGrouping(1);
  check("undo does not close or create tabs", removed.length === 0 && created.length === 0);
  check("undo ungroups the loose tab and restores the old group", ungrouped[0].join(",") === "1" && grouped[0].groupId === 9 && grouped[0].tabIds.join(",") === "2");
  check("undo says what it restored", result.ok === true && result.message.startsWith("Restored the previous groups."));
  check("undo can run once", (await ctx.undoLastGrouping(1)).message === "Nothing to undo.");
}

async function recoveryChecks() {
  const none = -1;
  const tabs = [plainTab(1, none), plainTab(2, none), plainTab(3, none), plainTab(4, none)];
  const groups = [
    { name: "One", ids: [1, 2] },
    { name: "Two", ids: [3, 4] },
  ];

  async function throwDuring(hookName) {
    const harness = mockChrome(tabs, async () => 41);
    const ctx = loadBackground(harness.chrome);
    ctx.groupFourTestHooks = {
      [hookName]: async () => {
        throw new Error(hookName);
      },
    };
    let thrown = false;
    try {
      await ctx.applyGroupsWithRecovery(1, groups, new Set([1, 2, 3, 4]), new Set(), false, {});
    } catch {
      thrown = true;
    }
    const rec = await ctx.getRecovery(1);
    const mutated = Boolean(rec && rec.mutated);
    const message = ctx.outcomeMessage({
      result: "red",
      applied: { created: mutated ? 1 : 0, requested: 2, mutated },
    });
    return { thrown, rec, mutated, message, undo: await ctx.hasUndo(1) };
  }

  const before = await throwDuring("beforeFirstGroup");
  check("throw before the first group is reported", before.thrown);
  check("throw before the first group does not claim a move", before.message.includes("stayed as they were"));
  check("throw before the first group has no undo", before.undo === false);

  for (const hook of ["afterFirstGroup", "duringStyle", "duringMove", "duringReveal"]) {
    const row = await throwDuring(hook);
    check(`throw during ${hook} keeps recovery`, row.thrown && row.mutated && row.undo);
    check(`throw during ${hook} does not claim no change`, row.message.includes("may have moved") && !row.message.includes("stayed as they were"));
  }

  const previewHarness = mockChrome(tabs, async () => 41);
  const preview = loadBackground(previewHarness.chrome);
  preview.groupFourTestHooks = {
    afterFirstGroup: async () => {
      throw new Error("preview apply");
    },
  };
  const previewResult = await preview.applyStoredPlan({
    windowId: 1,
    groups,
    validIds: [1, 2, 3, 4],
    existingIds: [],
    protectManual: false,
    fallback: false,
    mode: "regroup_all",
  });
  check(
    "preview apply keeps recovery after a mid-apply throw",
    previewResult.result === "red" &&
      previewResult.undo === true &&
      previewResult.message.includes("may have moved") &&
      (await preview.hasUndo(1)) === true
  );

  const twoTabs = [...tabs, { ...plainTab(11, none), windowId: 2 }, { ...plainTab(12, none), windowId: 2 }];
  const two = mockChrome(twoTabs, async () => 41);
  const ctxTwo = loadBackground(two.chrome);
  await ctxTwo.prepareRecovery(1, {
    windowId: 1,
    tabs: [{ id: 1, index: 0, pinned: false, groupId: null }],
    groups: [],
  });
  await ctxTwo.patchRecovery(1, { mutated: true, state: "completed" });
  await ctxTwo.prepareRecovery(2, {
    windowId: 2,
    tabs: [{ id: 11, index: 0, pinned: false, groupId: null }],
    groups: [],
  });
  await ctxTwo.patchRecovery(2, { mutated: true, state: "completed" });
  await ctxTwo.undoLastGrouping(2);
  check("undo in one window leaves the other recovery", (await ctxTwo.hasUndo(1)) === true && (await ctxTwo.hasUndo(2)) === false);

  ctxTwo.setWindowBusy(1, true);
  check("a busy window does not busy the other", ctxTwo.windowBusy(1) === true && ctxTwo.windowBusy(2) === false);
  const blockedGroup = await ctxTwo.groupCurrentWindow(1);
  const blockedUndo = await ctxTwo.undoLastGrouping(1);
  check("grouping waits on the same window", blockedGroup.result === "busy");
  check("undo waits on the same window", blockedUndo.result === "busy");
  check("the other window can still undo", (await ctxTwo.undoLastGrouping(2)).message === "Nothing to undo.");

  let moves = 0;
  const retryChrome = mockChrome(tabs, async (options) => options.groupId || 40);
  retryChrome.chrome.tabs.query = async () => [
    { id: 1, windowId: 1, index: 4, pinned: false, groupId: 3 },
    { id: 2, windowId: 1, index: 5, pinned: false, groupId: 3 },
  ];
  retryChrome.chrome.tabs.ungroup = async () => {};
  retryChrome.chrome.tabs.move = async () => {
    moves += 1;
    throw new Error("move failed");
  };
  retryChrome.chrome.tabGroups.get = async (id) => {
    if (id === 9) return { id, title: "School", color: "blue", collapsed: true };
    throw new Error("missing group");
  };
  retryChrome.stored.undoByWindow = {
    1: {
      windowId: 1,
      opId: "op-fail",
      state: "completed",
      mutated: true,
      layout: {
        windowId: 1,
        tabs: [
          { id: 1, index: 0, pinned: false, groupId: null },
          { id: 2, index: 1, pinned: false, groupId: 9 },
        ],
        groups: [{ id: 9, title: "School", color: "blue", collapsed: true }],
      },
    },
  };
  const retry = loadBackground(retryChrome.chrome);
  const firstUndo = await retry.undoLastGrouping(1);
  check("undo move failure keeps the record", firstUndo.ok === false && firstUndo.undo === true && (await retry.hasUndo(1)) === true);
  const secondUndo = await retry.undoLastGrouping(1);
  check("undo can retry after a move failure", secondUndo.ok === false && secondUndo.undo === true && moves === 4);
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
  const loaded = loadBackground(mockChrome([], async () => 1).chrome);
  undoPlanChecks(loaded);
  const described = loaded.describeGroups([
    { name: "School", ids: [1, 2, 3] },
    { name: "Note", ids: [4] },
    { name: "Misc", ids: [5] },
  ]);
  check(
    "preview keeps real groups and a one-tab misc",
    described.map((group) => `${group.name}:${group.count}`).join(",") === "School:3,Misc:1"
  );
  const sentence = loaded.previewMessage(
    [
      { name: "School", ids: [1, 2] },
      { name: "Guitar", ids: [3, 4, 5] },
    ],
    true
  );
  check(
    "preview names the groups before anything moves",
    sentence.startsWith("This would make 2 groups: School, 2 tabs; Guitar, 3 tabs.") &&
      sentence.includes("The model was unavailable")
  );
  await undoApplyChecks();
  await recoveryChecks();
  mergeChecks();
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("ok runtime checks");
}

main();
