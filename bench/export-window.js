// Export a Chrome window as a benchmark fixture.
//
// 1. Click into the window you want to export.
// 2. Open chrome://extensions, find Group Four, click "Inspect views: service worker".
// 3. Paste the line below into that console and press Enter. It logs the tab count and
//    copies the JSON to the clipboard.
// 4. Save it as bench/fixtures/real/<name>.json (that folder is gitignored).
//    Reference groupings get added to the file afterwards.
// 5. Copies all groups in the window now.

copy(JSON.stringify(await (async () => { const windows = await chrome.windows.getAll({ populate: true }); const groups = await chrome.tabGroups.query({}); const groupMap = Object.fromEntries(groups.map(g => [g.id, { title: g.title || "Untitled", color: g.color, tabs: [] }])); const ungrouped = []; let id = 1; for (const w of windows) { for (const t of w.tabs || []) { if (t.pinned || /^(chrome|chrome-extension|about|edge|devtools):/.test(t.url || "")) continue; const item = { id: id++, title: t.title || "", url: t.url || "" }; if (t.groupId !== -1 && groupMap[t.groupId]) { groupMap[t.groupId].tabs.push(item); } else { ungrouped.push(item); } } } const result = { name: "Real window", groups: Object.values(groupMap).filter(g => g.tabs.length > 0), ungrouped }; console.log(`Copied ${id - 1} tabs across ${result.groups.length} groups`); return result; })(), null, 2));
