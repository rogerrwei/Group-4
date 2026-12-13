// Checks training windows against the grouping rules the labels have to follow.
// Does not run the tab sorter.
//
//   node bench/check-train.js
//   node bench/check-train.js bench/fixtures/train/small.jsonl small
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "fixtures", "real", "train.jsonl");
const BANDS = {
  small: {
    minTabs: 8,
    maxTabs: 20,
    minActivities: 1,
    maxActivities: 2,
    minActivitySize: 3,
    miscMin: 2,
    miscMax: 5,
  },
  medium: {
    minTabs: 21,
    maxTabs: 45,
    minActivities: 2,
    maxActivities: 4,
    minActivitySize: 3,
    miscShareMin: 0.15,
    miscShareMax: 0.28,
  },
  large: {
    minTabs: 46,
    maxTabs: 70,
    minActivities: 4,
    maxActivities: 5,
    minActivitySize: 3,
  },
};
const FORBIDDEN = new Set([
  "docs",
  "gmail",
  "youtube",
  "chat",
  "google docs",
  "google drive",
  "google chat",
  "google sheets",
  "google slides",
  "slack",
  "discord",
]);

function isMisc(name) {
  return String(name || "").trim().toLowerCase() === "misc";
}

function checkWindow(row, lineNo, band) {
  const problems = [];
  const where = row && row.id ? row.id : `line ${lineNo}`;
  const minActivitySize = band ? band.minActivitySize : 2;
  if (!row || typeof row !== "object") return [`${where}: not an object`];
  if (!row.id) problems.push(`${where}: missing id`);
  if (!row.note || !String(row.note).trim()) problems.push(`${where}: missing note`);
  if (!Array.isArray(row.tabs) || !row.tabs.length) problems.push(`${where}: missing tabs`);
  if (!Array.isArray(row.groups) || !row.groups.length) problems.push(`${where}: missing groups`);
  if (problems.length) return problems;

  const ids = new Set();
  for (const tab of row.tabs) {
    if (!tab || !Number.isInteger(tab.id)) problems.push(`${where}: tab missing id`);
    else if (ids.has(tab.id)) problems.push(`${where}: duplicate tab id ${tab.id}`);
    else ids.add(tab.id);
    if (!tab.title || !String(tab.title).trim()) problems.push(`${where}: tab ${tab.id} missing title`);
    if (!tab.url || !String(tab.url).trim()) problems.push(`${where}: tab ${tab.id} missing url`);
  }

  const seen = new Map();
  let misc = 0;
  let activities = 0;
  const names = new Set();
  for (const group of row.groups) {
    const name = String(group.name || "").trim();
    if (!name) {
      problems.push(`${where}: blank group name`);
      continue;
    }
    if (names.has(name)) problems.push(`${where}: duplicate group ${name}`);
    names.add(name);
    if (FORBIDDEN.has(name.toLowerCase())) problems.push(`${where}: ${name} is not a group name`);
    if (isMisc(name)) misc += 1;
    else activities += 1;
    if (!Array.isArray(group.ids) || !group.ids.length) {
      problems.push(`${where}: ${name} has no tabs`);
      continue;
    }
    for (const id of group.ids) {
      if (!ids.has(id)) problems.push(`${where}: ${name} cites unknown id ${id}`);
      else seen.set(id, (seen.get(id) || 0) + 1);
    }
    if (!isMisc(name) && group.ids.length < minActivitySize) {
      problems.push(`${where}: ${name} has only ${group.ids.length} tabs`);
    }
  }

  if (misc !== 1) problems.push(`${where}: expected one Misc group, found ${misc}`);
  if (activities > 5) problems.push(`${where}: ${activities} activity groups`);
  for (const id of ids) {
    const n = seen.get(id) || 0;
    if (n !== 1) problems.push(`${where}: tab ${id} is in ${n} groups`);
  }
  if (!band || problems.length) return problems;

  const tabCount = row.tabs.length;
  if (tabCount < band.minTabs || tabCount > band.maxTabs) {
    problems.push(`${where}: ${tabCount} tabs is outside ${band.minTabs}-${band.maxTabs}`);
  }
  if (activities < band.minActivities || activities > band.maxActivities) {
    problems.push(
      `${where}: ${activities} activities, expected ${band.minActivities}-${band.maxActivities}`
    );
  }
  const miscGroup = row.groups.find((group) => isMisc(group.name));
  const miscCount = miscGroup && Array.isArray(miscGroup.ids) ? miscGroup.ids.length : 0;
  if (band.miscMin != null && (miscCount < band.miscMin || miscCount > band.miscMax)) {
    problems.push(`${where}: Misc has ${miscCount} tabs, expected ${band.miscMin}-${band.miscMax}`);
  }
  if (band.miscShareMin != null && tabCount) {
    const share = miscCount / tabCount;
    if (share < band.miscShareMin || share > band.miscShareMax) {
      problems.push(`${where}: Misc is ${Math.round(share * 100)}% of the window`);
    }
  }
  return problems;
}

function main() {
  const file = process.argv[2] ? path.resolve(process.argv[2]) : FILE;
  const bandName = process.argv[3];
  const band = bandName ? BANDS[bandName] : null;
  if (bandName && !band) {
    console.error(`Unknown band ${bandName}. Use small, medium, or large.`);
    process.exit(1);
  }
  if (!fs.existsSync(file)) {
    console.error(`Missing ${file}`);
    process.exit(1);
  }
  const lines = fs.readFileSync(file, "utf8").split("\n").filter((line) => line.trim());
  const problems = [];
  let tabs = 0;
  const activities = [];
  for (let i = 0; i < lines.length; i += 1) {
    let row;
    try {
      row = JSON.parse(lines[i]);
    } catch (error) {
      problems.push(`line ${i + 1}: ${error.message}`);
      continue;
    }
    problems.push(...checkWindow(row, i + 1, band));
    if (row && Array.isArray(row.tabs)) tabs += row.tabs.length;
    if (row && Array.isArray(row.groups)) {
      activities.push(row.groups.filter((group) => !isMisc(group.name)).length);
    }
  }
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  const tally = activities.reduce((map, n) => {
    map[n] = (map[n] || 0) + 1;
    return map;
  }, {});
  console.log(
    `ok ${lines.length} windows, ${tabs} tabs, activities per window ${JSON.stringify(tally)}`
  );
}

main();
