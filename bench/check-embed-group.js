// Score labeled windows with the local quantized model. No network.
const fs = require("fs");
const path = require("path");
const { scoreFixture } = require("./score");
const { G, withHost } = require("./candidates/shared");
const { embeddingText } = require("../embed-cache");

const ROOT = path.join(__dirname, "..");
const MODEL = path.join(ROOT, "model");
const ONNX = path.join(MODEL, "onnx", "model_quantized.onnx");

function band(size) {
  if (size <= 20) return "small";
  if (size <= 45) return "medium";
  return "large";
}

function loadDir(dir, source) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const data = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      if (!data.reference && Array.isArray(data.groups)) data.reference = data.groups;
      return { ...data, file, source };
    })
    .filter((fixture) => Array.isArray(fixture.tabs) && Array.isArray(fixture.reference));
}

function rowsFrom(output, count) {
  const listed = typeof output.tolist === "function" ? output.tolist() : output;
  if (count === 1 && listed.length && typeof listed[0] === "number") return [listed];
  return listed;
}

const BATCH = 8;

function eligible(tab) {
  if (tab.pinned) return false;
  const url = tab.url || "";
  return !["chrome://", "chrome-extension://", "about:", "edge://", "devtools://"].some((prefix) =>
    url.startsWith(prefix)
  );
}

async function embedAll(extractor, texts) {
  const vectors = [];
  for (let start = 0; start < texts.length; start += BATCH) {
    const chunk = texts.slice(start, start + BATCH);
    const output = await extractor(chunk, { pooling: "cls", normalize: true });
    vectors.push(...rowsFrom(output, chunk.length));
    if (typeof output.dispose === "function") output.dispose();
  }
  return vectors;
}

function meanOf(rows, key) {
  if (!rows.length) return 0;
  return rows.reduce((sum, row) => sum + row.result[key], 0) / rows.length;
}

function isMiscName(name) {
  return String(name || "").trim().toLowerCase() === "misc";
}

function copyTabs(tabs, byText) {
  return withHost(tabs)
    .filter(eligible)
    .map((tab) => ({
      ...tab,
      vector: byText.get(embeddingText(tab)),
    }));
}

function usingPersonalWords(fixture, fn) {
  const titles = (fixture.tabs || []).map((tab) => tab.title || "");
  G.setPersonalWords(G.learnPersonalWords(titles));
  try {
    return fn();
  } finally {
    G.setPersonalWords([]);
  }
}

function clusterOptions(spec, tabCount) {
  if (!spec) return {};
  return {
    slots: spec.slots(tabCount),
    decentFloor: spec.decent,
    coarseFloor: spec.coarse,
    lexicalWeight: spec.lexical,
  };
}

function scoreCluster(fixture, byText, spec) {
  return usingPersonalWords(fixture, () => {
    const tabs = copyTabs(fixture.tabs, byText);
    const groups = G.clusterTabs(tabs, clusterOptions(spec, tabs.length));
    return scoreFixture(fixture, groups);
  });
}

function holdOut(fixture, byText) {
  const tabs = copyTabs(fixture.tabs, byText);
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const activities = fixture.reference.filter(
    (group) => !isMiscName(group.name) && group.ids.length >= 2
  );
  const ungroupedIds = [];
  const existing = [];
  activities.forEach((group, index) => {
    const hold = group.ids[group.ids.length - 1];
    ungroupedIds.push(hold);
    existing.push({
      keepId: 1000 + index,
      name: group.name,
      color: "blue",
      tabs: group.ids.filter((id) => id !== hold).map((id) => byId.get(id)),
    });
  });
  const misc = fixture.reference.find((group) => isMiscName(group.name));
  if (misc && misc.ids.length) {
    existing.push({
      keepId: 1999,
      name: "Misc",
      color: "grey",
      tabs: misc.ids.map((id) => byId.get(id)),
    });
  }
  return {
    existing,
    ungrouped: ungroupedIds.map((id) => byId.get(id)).filter(Boolean),
  };
}

function fullAssignment(existing, produced) {
  const byKeep = new Map();
  for (const group of existing) {
    byKeep.set(group.keepId, {
      name: group.name,
      ids: group.tabs.map((tab) => tab.id),
    });
  }
  const fresh = [];
  for (const group of produced) {
    if (group.keepId != null && byKeep.has(group.keepId)) {
      byKeep.get(group.keepId).ids.push(...group.ids);
    } else {
      fresh.push({ name: group.name, ids: [...group.ids] });
    }
  }
  return [...byKeep.values(), ...fresh];
}

function scoreSplit(fixture, split, joinExisting) {
  if (!split || !split.ungrouped.length || !split.existing.length) return null;
  return usingPersonalWords(fixture, () => {
    const produced = G.mergeIntoExisting(split.existing, split.ungrouped, { joinExisting });
    return scoreFixture(fixture, fullAssignment(split.existing, produced));
  });
}

function scoreMode(fixture, byText, joinExisting) {
  return scoreSplit(fixture, holdOut(fixture, byText), joinExisting);
}

function orderSplit(fixture, byText) {
  const tabs = copyTabs(fixture.tabs, byText);
  const count = Math.floor(tabs.length / 2);
  if (!count || count === tabs.length) return null;
  return {
    existing: [
      {
        keepId: 1000,
        name: "Open tabs",
        color: "grey",
        tabs: tabs.slice(0, count),
      },
    ],
    ungrouped: tabs.slice(count),
  };
}

function formatResult(result) {
  return `score ${result.score.toFixed(3)}  f1 ${result.f1.toFixed(3)}  p ${result.precision.toFixed(3)}  r ${result.recall.toFixed(3)}  groups ${result.groups}/${result.refGroups}  frag ${result.fragmentation.toFixed(3)}  misc ${result.miscShare.toFixed(3)}`;
}

function growingCap(tabCount) {
  if (tabCount <= 20) return 5;
  if (tabCount <= 45) return 7;
  return 9;
}

function candidates() {
  const caps = [
    { name: "5", slots: () => 5 },
    { name: "7", slots: () => 7 },
    { name: "9", slots: () => 9 },
    { name: "grow", slots: growingCap },
  ];
  const floors = [0.64, 0.68, 0.72, 0.76, 0.8].map((decent) => ({
    decent,
    coarse: Math.round((decent - 0.04) * 100) / 100,
  }));
  floors.push({ decent: 0.72, coarse: 0.6 });
  const weights = [0, 0.05, 0.1];
  const specs = [];
  for (const cap of caps) {
    for (const floor of floors) {
      for (const lexical of weights) {
        specs.push({
          name: `cap=${cap.name} floor=${floor.decent.toFixed(2)}/${floor.coarse.toFixed(2)} lex=${lexical.toFixed(2)}`,
          slots: cap.slots,
          decent: floor.decent,
          coarse: floor.coarse,
          lexical,
        });
      }
    }
  }
  return specs;
}

function evaluate(fixtures, spec) {
  return fixtures.map((fixture) => ({
    fixture,
    result: scoreCluster(fixture, fixture.vectors, spec),
  }));
}

function smallFrag(rows) {
  const small = rows.filter(
    (row) => row.fixture.source === "synthetic" && band(row.fixture.tabs.length) === "small"
  );
  return meanOf(small, "fragmentation");
}

async function main() {
  if (!fs.existsSync(ONNX)) {
    console.log("model/ is missing, no score");
    return;
  }
  const fixtures = [
    ...loadDir(path.join(__dirname, "fixtures", "synthetic"), "synthetic"),
    ...loadDir(path.join(__dirname, "fixtures", "real"), "real"),
  ];
  if (!fixtures.length) {
    console.log("no labeled fixtures");
    return;
  }
  const { pipeline, env } = await import("@huggingface/transformers");
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  const started = Date.now();
  const extractor = await pipeline("feature-extraction", MODEL, { dtype: "q8" });
  let texts = 0;
  for (const fixture of fixtures) {
    const byText = new Map();
    const pending = [];
    for (const tab of withHost(fixture.tabs)) {
      const text = embeddingText(tab);
      if (!text || byText.has(text) || pending.includes(text)) continue;
      pending.push(text);
    }
    const encoded = await embedAll(extractor, pending);
    pending.forEach((text, index) => byText.set(text, encoded[index]));
    fixture.vectors = byText;
    texts += pending.length;
  }
  const embedMs = Date.now() - started;
  const synthetic = fixtures.filter((fixture) => fixture.source === "synthetic");
  const real = fixtures.filter((fixture) => fixture.source === "real");
  console.log(
    `path per-window  batch ${BATCH}  deduped inside each window  synthetic ${synthetic.length}  real ${real.length}`
  );
  console.log("real windows are development data already inspected, not a fresh holdout");
  console.log(`embed ${embedMs} ms  texts ${texts}`);
  console.log("reference-assisted: existing groups come from the reference, one tab held out of each activity");
  for (const mode of [
    { name: "regroup", join: null },
    { name: "ungrouped", join: false },
    { name: "adjust", join: true },
  ]) {
    console.log(mode.name);
    for (const source of ["synthetic", "real"]) {
      const rows = [];
      for (const fixture of fixtures.filter((item) => item.source === source)) {
        const result =
          mode.join == null
            ? scoreCluster(fixture, fixture.vectors, null)
            : scoreMode(fixture, fixture.vectors, mode.join);
        if (!result) continue;
        rows.push({ fixture, result });
        console.log(`  ${fixture.source}/${fixture.file}  tabs ${fixture.tabs.length}  ${formatResult(result)}`);
      }
      console.log(
        `  ${source}  windows ${rows.length}  score ${meanOf(rows, "score").toFixed(3)}  f1 ${meanOf(rows, "f1").toFixed(3)}  p ${meanOf(rows, "precision").toFixed(3)}  r ${meanOf(rows, "recall").toFixed(3)}  frag ${meanOf(rows, "fragmentation").toFixed(3)}  misc ${meanOf(rows, "miscShare").toFixed(3)}`
      );
    }
  }
  console.log("order-based: first half of eligible tabs, in file order, is one existing group; pinned tabs are skipped");
  for (const mode of [
    { name: "ungrouped", join: false },
    { name: "adjust", join: true },
  ]) {
    console.log(`order ${mode.name}`);
    for (const source of ["synthetic", "real"]) {
      const rows = [];
      for (const fixture of fixtures.filter((item) => item.source === source)) {
        const result = scoreSplit(fixture, orderSplit(fixture, fixture.vectors), mode.join);
        if (!result) continue;
        rows.push({ fixture, result });
        console.log(`  ${fixture.source}/${fixture.file}  tabs ${fixture.tabs.length}  ${formatResult(result)}`);
      }
      console.log(
        `  ${source}  windows ${rows.length}  score ${meanOf(rows, "score").toFixed(3)}  f1 ${meanOf(rows, "f1").toFixed(3)}  p ${meanOf(rows, "precision").toFixed(3)}  r ${meanOf(rows, "recall").toFixed(3)}  frag ${meanOf(rows, "fragmentation").toFixed(3)}  misc ${meanOf(rows, "miscShare").toFixed(3)}`
      );
    }
  }

  const specs = candidates();
  const baseRows = evaluate(synthetic, null);
  const baseSmall = smallFrag(baseRows);
  const baseSynth = meanOf(baseRows, "f1");
  let best = null;
  console.log("sweep");
  for (const spec of specs) {
    const rows = evaluate(synthetic, spec);
    const synthF1 = meanOf(rows, "f1");
    const frag = smallFrag(rows);
    const eligible = frag <= baseSmall + 1e-9;
    console.log(
      `  ${spec.name}  synth f1 ${synthF1.toFixed(3)}  small frag ${frag.toFixed(3)}  ${eligible ? "eligible" : "small-split"}`
    );
    if (!eligible) continue;
    if (!best || synthF1 > best.synthF1) best = { spec, synthF1, frag };
  }
  const realBase = evaluate(real, null);
  const realBest = evaluate(real, best.spec);
  const baseF1 = meanOf(realBase, "f1");
  const bestF1 = meanOf(realBest, "f1");
  const baseFrag = meanOf(realBase, "fragmentation");
  const bestFrag = meanOf(realBest, "fragmentation");
  console.log(
    `held out  current f1 ${baseF1.toFixed(3)} frag ${baseFrag.toFixed(3)}  ${best.spec.name} f1 ${bestF1.toFixed(3)} frag ${bestFrag.toFixed(3)}`
  );
  if (best.synthF1 <= baseSynth + 1e-9 || !(bestF1 > baseF1 && bestFrag <= baseFrag + 1e-9)) {
    console.log("keep current settings");
    return;
  }
  console.log(`adopt ${best.spec.name}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
