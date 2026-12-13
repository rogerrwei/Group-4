// Snapshot queue updates. A lost collector response can send the same id again.
const SNAPSHOT_LIMIT = 40;

function appendSnapshot(queue, snapshot, limit) {
  const cap = limit > 0 ? limit : SNAPSHOT_LIMIT;
  return [...(Array.isArray(queue) ? queue : []), snapshot].slice(-cap);
}

function removeSentSnapshots(queue, ids) {
  const sent = new Set(ids || []);
  return (Array.isArray(queue) ? queue : []).filter((snapshot) => snapshot && !sent.has(snapshot.id));
}

function knownSnapshotIds(text) {
  const ids = new Set();
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && row.id) ids.add(row.id);
    } catch {
      // A damaged line does not block the rest of the log.
    }
  }
  return ids;
}

function unseenSnapshots(existingIds, snapshots) {
  const seen = existingIds instanceof Set ? new Set(existingIds) : new Set(existingIds || []);
  const fresh = [];
  for (const snapshot of snapshots || []) {
    if (!snapshot || !snapshot.id || !snapshot.at || !snapshot.reason || seen.has(snapshot.id)) continue;
    seen.add(snapshot.id);
    fresh.push(snapshot);
  }
  return fresh;
}

const snapshotQueueApi = {
  SNAPSHOT_LIMIT,
  appendSnapshot,
  removeSentSnapshots,
  knownSnapshotIds,
  unseenSnapshots,
};

if (typeof module !== "undefined" && module.exports) module.exports = snapshotQueueApi;
Object.assign(globalThis, snapshotQueueApi);
