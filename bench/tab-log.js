// Local tab log. Listens on this computer only and appends snapshots from
// the Group Four extension to bench/fixtures/real/tab-log.jsonl.
// That folder is gitignored. Leave this process running.

const http = require("http");
const fs = require("fs");
const path = require("path");

const HOST = "127.0.0.1";
const PORT = 47321;
const FILE = path.join(__dirname, "fixtures", "real", "tab-log.jsonl");
const { knownSnapshotIds, unseenSnapshots } = require("../snapshot-queue");

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 2_000_000) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

const server = http.createServer(async (req, res) => {
  if (req.socket.remoteAddress !== "127.0.0.1" && req.socket.remoteAddress !== "::ffff:127.0.0.1") {
    send(res, 403, { ok: false });
    return;
  }
  if (req.method === "GET" && req.url === "/health") {
    send(res, 200, { ok: true });
    return;
  }
  if (req.method !== "POST" || req.url !== "/v1/snapshots") {
    send(res, 404, { ok: false });
    return;
  }
  if (req.headers["x-group-four-log"] !== "local") {
    send(res, 403, { ok: false });
    return;
  }
  try {
    const parsed = JSON.parse(await readBody(req));
    const snapshots = Array.isArray(parsed.snapshots) ? parsed.snapshots : [];
    const existing = fs.existsSync(FILE) ? fs.readFileSync(FILE, "utf8") : "";
    const fresh = unseenSnapshots(knownSnapshotIds(existing), snapshots);
    const lines = fresh.map((snapshot) => JSON.stringify(snapshot));
    if (lines.length) {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.appendFileSync(FILE, `${lines.join("\n")}\n`);
    }
    send(res, 200, { ok: true, wrote: lines.length });
  } catch (error) {
    send(res, 400, { ok: false, error: error.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Group Four tab log listening on http://${HOST}:${PORT}`);
  console.log(FILE);
});
