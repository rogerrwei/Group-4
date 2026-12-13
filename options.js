const box = document.querySelector("#stage-timing");
const list = document.querySelector("#stage-timings");

function renderTimings(rows) {
  list.replaceChildren();
  const items = Array.isArray(rows) ? rows : [];
  if (!items.length) {
    const empty = document.createElement("li");
    empty.textContent = "No timings yet.";
    list.append(empty);
    return;
  }
  for (const row of items) {
    const item = document.createElement("li");
    const fallback = row.fallback ? " · fallback" : "";
    item.textContent = `${stageTimingLabel(row)} · ${row.mode || "unknown"} · ${row.tabCount} tabs · ${row.totalMs} ms total · ${row.embedMs} ms embed · ${row.cacheHits} hits · ${row.cacheMisses} misses${fallback}`;
    list.append(item);
  }
}

if (globalThis.chrome && chrome.storage && chrome.storage.local) {
  chrome.storage.local.get(["stageTiming", "stageTimings"], (stored) => {
    box.checked = Boolean(stored && stored.stageTiming);
    renderTimings(stored && stored.stageTimings);
  });
  box.addEventListener("change", () => {
    chrome.storage.local.set({ stageTiming: box.checked });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.stageTimings) renderTimings(changes.stageTimings.newValue);
  });
} else {
  renderTimings([]);
}
