// Memory-only embedding cache and batched inference. No tab text is logged.
// EMBED_MODEL_ID must change when the ONNX file or the title/host/path text changes.
const EMBED_CACHE_LIMIT = 500;
const EMBED_MODEL_ID = "bge-small-group-four-q8";
const EMBED_BATCH = 8;
const STAGE_TIMING_LIMIT = 30;

const embeddingCache = new Map();

function embeddingCacheKey(modelId, text) {
  return `${modelId}\0${text}`;
}

function resetEmbeddingCache() {
  embeddingCache.clear();
}

function rememberEmbedding(modelId, text, vector) {
  const key = embeddingCacheKey(modelId, text);
  if (embeddingCache.has(key)) embeddingCache.delete(key);
  embeddingCache.set(key, vector);
  while (embeddingCache.size > EMBED_CACHE_LIMIT) {
    const oldest = embeddingCache.keys().next().value;
    embeddingCache.delete(oldest);
  }
}

function readEmbedding(modelId, text) {
  const key = embeddingCacheKey(modelId, text);
  if (!embeddingCache.has(key)) return undefined;
  const vector = embeddingCache.get(key);
  embeddingCache.delete(key);
  embeddingCache.set(key, vector);
  return vector;
}

function embeddingText(tab) {
  const title = String((tab && tab.title) || "").trim();
  let host = "";
  let path = "";
  try {
    const url = new URL((tab && tab.url) || "");
    host = url.hostname.replace(/^www\./, "");
    const rawPath = String((tab && tab.url) || "").match(/^[^?#]*?\/\/[^/?#]*([^?#]*)/);
    path = rawPath ? rawPath[1] : url.pathname || "";
  } catch {
    host = "";
    path = "";
  }
  return [title, host, path].filter(Boolean).join(" ");
}

function vectorsReady(vectors, count) {
  if (!Array.isArray(vectors) || vectors.length !== count) return false;
  if (!count) return true;
  const width = vectors[0] && vectors[0].length;
  if (!width) return false;
  return vectors.every(
    (vector) =>
      Array.isArray(vector) &&
      vector.length === width &&
      vector.every((value) => typeof value === "number" && Number.isFinite(value))
  );
}

function deadlineExpired(startedAt, now, limitMs) {
  return now - startedAt >= limitMs;
}

function maySendEmbed(startedAt, now, limitMs, settled) {
  return !settled && !deadlineExpired(startedAt, now, limitMs);
}

async function runEmbedDelivery({ startedAt, now, limitMs, setup, send, isSettled }) {
  try {
    await setup();
  } catch (error) {
    return { sent: false, clearOffscreen: true, error };
  }
  if ((typeof isSettled === "function" && isSettled()) || !maySendEmbed(startedAt, now(), limitMs, false)) {
    return { sent: false, clearOffscreen: false };
  }
  const vectors = await send();
  return { sent: true, clearOffscreen: false, vectors };
}

function stageTimingLabel(row) {
  if (!row || !row.cacheMisses) return "cache hit";
  return "cache miss";
}

function rememberStageTiming(rows, row, limit) {
  const cap = limit > 0 ? limit : STAGE_TIMING_LIMIT;
  return [...(Array.isArray(rows) ? rows : []), row].slice(-cap);
}

function planEmbedding(texts, modelId) {
  const misses = [];
  const seen = new Map();
  const slots = [];
  let cacheHits = 0;
  for (const text of texts) {
    const cached = readEmbedding(modelId, text);
    if (cached) {
      cacheHits += 1;
      slots.push({ kind: "hit", vector: cached });
      continue;
    }
    if (seen.has(text)) {
      slots.push({ kind: "dup", miss: seen.get(text) });
      continue;
    }
    const miss = misses.length;
    seen.set(text, miss);
    misses.push(text);
    slots.push({ kind: "miss", miss });
  }
  return {
    cacheHits,
    misses,
    assemble(inferred) {
      if (!vectorsReady(inferred, misses.length)) return null;
      for (let index = 0; index < misses.length; index += 1) {
        rememberEmbedding(modelId, misses[index], inferred[index]);
      }
      return slots.map((slot) => (slot.kind === "hit" ? slot.vector : inferred[slot.miss]));
    },
  };
}

async function embedInBatches(texts, embedChunk, isCancelled, batchSize) {
  const size = batchSize > 0 ? batchSize : EMBED_BATCH;
  if (!Array.isArray(texts) || !texts.length) return [];
  const vectors = [];
  for (let start = 0; start < texts.length; start += size) {
    if (typeof isCancelled === "function" && isCancelled()) {
      const error = new Error("cancelled");
      error.code = "cancelled";
      throw error;
    }
    const chunk = texts.slice(start, start + size);
    const rows = await embedChunk(chunk);
    if (!Array.isArray(rows) || rows.length !== chunk.length) {
      throw new Error("embedding batch length");
    }
    vectors.push(...rows);
  }
  return vectors;
}

const embedCacheApi = {
  EMBED_CACHE_LIMIT,
  EMBED_MODEL_ID,
  EMBED_BATCH,
  STAGE_TIMING_LIMIT,
  resetEmbeddingCache,
  rememberEmbedding,
  readEmbedding,
  planEmbedding,
  embedInBatches,
  embeddingText,
  vectorsReady,
  deadlineExpired,
  maySendEmbed,
  runEmbedDelivery,
  stageTimingLabel,
  rememberStageTiming,
};

if (typeof module !== "undefined" && module.exports) module.exports = embedCacheApi;
Object.assign(globalThis, embedCacheApi);
