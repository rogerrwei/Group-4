const MODEL_URL = chrome.runtime.getURL("model");
const WASM_BASE = chrome.runtime.getURL("node_modules/onnxruntime-web/dist/");

let pipelinePromise = null;
let queue = Promise.resolve();
const activeEmbeds = new Set();
const cancelledEmbeds = new Set();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message) return;
  if (message.type === "group-four-embed-cancel") {
    if (activeEmbeds.has(message.id)) cancelledEmbeds.add(message.id);
    return;
  }
  if (message.type !== "group-four-embed") return;
  const id = message.id;
  activeEmbeds.add(id);
  const run = queue.then(() =>
    embed(message.texts, () => cancelledEmbeds.has(id))
  );
  queue = run.then(
    () => {},
    () => {}
  );
  const finish = () => {
    activeEmbeds.delete(id);
    cancelledEmbeds.delete(id);
  };
  run.then(
    (vectors) => {
      finish();
      sendResponse({ ok: true, vectors });
    },
    (error) => {
      finish();
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  );
  return true;
});

function loadPipeline() {
  if (!pipelinePromise) {
    pipelinePromise = import("./vendor/transformers.web.js")
      .then(({ pipeline, env }) => {
        env.allowRemoteModels = false;
        env.allowLocalModels = true;
        env.useBrowserCache = false;
        env.backends.onnx.wasm.wasmPaths = {
          mjs: `${WASM_BASE}ort-wasm-simd-threaded.asyncify.mjs`,
          wasm: `${WASM_BASE}ort-wasm-simd-threaded.asyncify.wasm`,
        };
        env.backends.onnx.wasm.numThreads = 1;
        return pipeline("feature-extraction", MODEL_URL, {
          dtype: "q8",
          device: "wasm",
        });
      })
      .catch((error) => {
        pipelinePromise = null;
        throw error;
      });
  }
  return pipelinePromise;
}

function rowsFrom(output, count) {
  const listed = output.tolist();
  if (count === 1 && listed.length && typeof listed[0] === "number") return [listed];
  return listed;
}

async function embed(texts, isCancelled) {
  if (!Array.isArray(texts) || !texts.length) return [];
  const extractor = await loadPipeline();
  return globalThis.embedInBatches(
    texts,
    async (chunk) => {
      const output = await extractor(chunk, { pooling: "cls", normalize: true });
      const rows = rowsFrom(output, chunk.length);
      if (typeof output.dispose === "function") output.dispose();
      return rows;
    },
    isCancelled,
    globalThis.EMBED_BATCH
  );
}
