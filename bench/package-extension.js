// Build dist/group-four-<version>.zip with the model and the ONNX files the offscreen page loads.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const version = manifest.version;
const zipName = `group-four-${version}.zip`;
const files = [
  "manifest.json",
  "background.js",
  "group.js",
  "embed-cache.js",
  "snapshot-queue.js",
  "offscreen.html",
  "offscreen.js",
  "options.html",
  "options.js",
  "popup.html",
  "popup.js",
  "icons/icon16.png",
  "icons/icon48.png",
  "icons/icon128.png",
  "vendor/transformers.web.js",
  "model/config.json",
  "model/tokenizer.json",
  "model/tokenizer_config.json",
  "model/onnx/model_quantized.onnx",
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs",
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm",
];

const missing = files.filter((rel) => !fs.existsSync(path.join(root, rel)));
if (missing.length) {
  console.error("Refusing to build a package that would fall back to lexical grouping.");
  for (const rel of missing) console.error(`Missing ${rel}`);
  process.exit(1);
}

const installers = [
  path.join(root, "install.sh"),
  path.join(root, "..", "Personal Website", "work", "group-four", "install.sh"),
];
for (const installer of installers) {
  if (!fs.existsSync(installer)) continue;
  const text = fs.readFileSync(installer, "utf8");
  const pointsAtZip =
    text.includes(`VERSION="${version}"`) && text.includes("group-four-${VERSION}.zip");
  if (!pointsAtZip) {
    console.error(`${installer} does not download ${zipName}`);
    process.exit(1);
  }
}

const dist = path.join(root, "dist");
fs.mkdirSync(dist, { recursive: true });
const zipPath = path.join(dist, zipName);
if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);

const stage = fs.mkdtempSync(path.join(os.tmpdir(), "group-four-package-"));
try {
  for (const rel of files) {
    const dest = path.join(stage, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(root, rel), dest);
  }
  execFileSync("zip", ["-r", "-X", zipPath, "."], { cwd: stage, stdio: "inherit" });
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}

const listing = execFileSync("unzip", ["-l", zipPath], { encoding: "utf8" });
const required = [
  "model/onnx/model_quantized.onnx",
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm",
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs",
  "vendor/transformers.web.js",
  "manifest.json",
];
for (const rel of required) {
  if (!listing.includes(rel)) {
    console.error(`Zip is missing ${rel}`);
    process.exit(1);
  }
}

const size = fs.statSync(zipPath).size;
console.log(`${zipName} ${size} bytes`);
