"use strict";

// Runs off the HTTP thread. Only numeric usage, model/provider metadata and
// hashed identities cross the boundary into this local, append-safe index.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { createUsageDeltaState, consumeUsageDelta } = require("./codex-token-usage");
const { applyCodexModelEvent, currentCodexModel, createCodexModelAttributionState } = require("./codex-model-attribution");
const { isCodexTotalOnlyResetSentinel } = require("./codex-usage-record");

const routers = { zrouter: ".zrouter", ccSwitch: ".cc-switch" };
const digest = (value) => crypto.createHash("sha256").update(value).digest("hex").slice(0, 32);
const number = (value) => Number.isSafeInteger(Number(value)) && value > 0 ? Number(value) : 0;

function tokens(input, output, read, write, reasoning, total) {
  const cached = number(read);
  const generated = number(output);
  return {
    input_tokens: Math.max(0, number(input) - cached),
    cached_input_tokens: cached,
    cache_creation_input_tokens: number(write),
    output_tokens: generated,
    reasoning_output_tokens: Math.min(number(reasoning), generated),
    total_tokens: number(total) || number(input) + generated,
    conversation_count: 1,
  };
}

function importRouter(db, file, channel, full, balances) {
  if (!fs.existsSync(file)) return "absent";
  const source = new DatabaseSync(file, { readOnly: true });
  try {
    const fields = new Set(source.prepare("PRAGMA table_info(proxy_request_logs)").all().map(r => r.name));
    if (!fields.has("data_source")) return "unsupported";
    const optional = (name, fallback = "NULL") => fields.has(name) ? name : fallback + " AS " + name;
    const start = full ? 0 : db.prepare("SELECT coalesce(max(stamp),0) AS stamp FROM events WHERE channel=?").get(channel).stamp;
    const rows = source.prepare("SELECT request_id, created_at, model, input_tokens, output_tokens, " +
      ["session_id", "request_model", "cache_read_tokens", "cache_creation_tokens", "reasoning_tokens",
        "total_cost_usd", "pricing_known", "input_token_semantics"].map(name => optional(name)).join(", ") +
      " FROM proxy_request_logs WHERE app_type='codex' AND data_source='proxy' AND status_code BETWEEN 200 AND 299 " +
      " AND created_at >= ? ORDER BY created_at");
    const write = db.prepare("INSERT INTO events VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp, data=excluded.data, session=excluded.session WHERE data<>excluded.data OR stamp<>excluded.stamp OR session<>excluded.session");
    for (const row of rows.iterate(Math.max(0, Math.floor(start / 1000) - 3600))) {
      if (!row.request_id || !row.created_at) continue;
      const stamp = row.created_at > 1e12 ? row.created_at : row.created_at * 1000;
      if (!Number.isFinite(new Date(stamp).getTime())) continue;
      const read = number(row.cache_read_tokens);
      const writeTokens = number(row.cache_creation_tokens);
      const exclusive = row.input_token_semantics === 2 || read > row.input_tokens;
      const input = number(row.input_tokens) + (exclusive ? read : 0);
      const usage = tokens(input, row.output_tokens, read, writeTokens, row.reasoning_tokens,
        input + number(row.output_tokens) + (exclusive ? writeTokens : 0));
      if (!usage.total_tokens) continue;
      const cost = Number(row.total_cost_usd);
      const priced = row.pricing_known !== 0 && Number.isFinite(cost) && cost >= 0 &&
        (cost > 0 || (row.pricing_known === 1 && row.total_cost_usd != null));
      const session = row.session_id ? digest(String(row.session_id).replace(/^codex_/, "")) : "";
      const model = String(row.model || row.request_model || "unknown").slice(0, 150);
      write.run(channel + ":" + digest(String(row.request_id)), channel, session, stamp,
        JSON.stringify({ model, usage, cost: priced ? cost : null }));
    }
    if (channel === "zrouter" && source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zrouter_balances'").get()) {
      const available = source.prepare("SELECT b.remaining, b.unlimited, b.checked_at, b.error IS NOT NULL AND b.error<>'' AS failed, p.name FROM zrouter_balances b LEFT JOIN providers p ON p.id=b.provider_id AND p.app_type=b.app_type WHERE b.app_type='codex'");
      for (const row of available.all()) {
        balances.push({ name: row.name || "Zrouter", remaining: row.remaining == null ? null : Number(row.remaining),
          unlimited: Boolean(row.unlimited), checkedAt: row.checked_at, error: Boolean(row.failed), unit: "" });
      }
    }
    return "ready";
  } finally {
    source.close();
  }
}

function isMetadata(line) {
  return /session_meta|turn_context|token_usage_record|token_count|model[_/]rerouted/.test(line.toString("utf8", 0, 220));
}

// File offsets are bytes, committed only after a newline. A partial write is
// read again on the next pass. Skip message bodies before JSON decoding.
function scanFile(db, file, full) {
  const stat = fs.statSync(file);
  const fileId = digest(file);
  const previous = !full && db.prepare("SELECT * FROM files WHERE id=?").get(fileId);
  const resume = previous && previous.inode === String(stat.ino) && previous.offset <= stat.size &&
    (previous.offset !== stat.size || previous.mtime === stat.mtimeMs);
  const start = resume ? previous.offset : 0;
  if (start === stat.size) return;
  const state = resume ? JSON.parse(previous.state) : {
    channel: "local", session: digest(path.basename(file, ".jsonl").slice(-36)),
    model: createCodexModelAttributionState(), delta: createUsageDeltaState(),
  };
  const write = db.prepare("INSERT OR REPLACE INTO events VALUES(?,?,?,?,?)");
  const fd = fs.openSync(file, "r");
  let offset = start;
  const buf = Buffer.allocUnsafe(256 * 1024);
  let tail = Buffer.alloc(0);
  let skipping = false;
  try {
    let pos = start;
    while (pos < stat.size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, stat.size - pos), pos);
      if (!n) break;
      pos += n;
      let part = buf.subarray(0, n);
      if (skipping) {
        const end = part.indexOf(10);
        if (end < 0) continue;
        part = part.subarray(end + 1);
        offset = pos - part.length;
        skipping = false;
      }
      const chunk = tail.length ? Buffer.concat([tail, part]) : part;
      let begin = 0;
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, begin)) {
        const line = chunk.subarray(begin, end);
        begin = end + 1;
        offset += line.length + 1;
        if (!isMetadata(line)) continue;
        let event;
        try { event = JSON.parse(line.toString()); } catch { continue; }
        const p = event.payload || {};
        if (event.type === "session_meta" && !state.meta) {
          state.meta = true;
          state.fork = Boolean(p.forked_from_id);
          if (p.id) state.session = digest(String(p.id));
          state.channel = p.model_provider === "openai" ? "openai" : p.model_provider ? "custom" : "local";
        }
        if (event.type === "token_usage_record") {
          state.responseId = p.response_id ? digest(String(p.response_id)) : null;
          state.responseModel = typeof p.model === "string" ? p.model : null;
          continue;
        }
        applyCodexModelEvent(state.model, event);
        state.model.rerouteReason = null;
        if (event.type === "turn_context") {
          state.responseModel = null;
          state.responseId = null;
        }
        if (p.type !== "token_count" || !p.info) continue;
        const { last_token_usage: last, total_token_usage: total } = p.info;
        const delta = consumeUsageDelta(state.delta, last, total);
        if (!delta || isCodexTotalOnlyResetSentinel(last, total)) continue;
        const stamp = Date.parse(event.timestamp);
        const usage = tokens(delta.input_tokens, delta.output_tokens, delta.cached_input_tokens,
          delta.cache_creation_input_tokens, delta.reasoning_output_tokens, delta.total_tokens);
        if (!usage.total_tokens || !Number.isFinite(stamp)) continue;
        const selected = currentCodexModel(state.model) || "unknown";
        const model = state.responseModel || selected;
        state.responseModel = null;
        write.run("log:" + state.session + ":" + event.timestamp, state.channel, state.session, stamp,
          JSON.stringify({ model, selected, usage, fork: state.fork, confirmed: Boolean(state.responseId) }));
        state.responseId = null;
      }
      // Large images and tool output may span hundreds of chunks. Never
      // repeatedly copy those lines or persist a cursor mid-record.
      const rest = chunk.subarray(begin);
      skipping = rest.length > 1024 * 1024 ||
        (rest.length >= 220 && !isMetadata(rest));
      tail = skipping ? Buffer.alloc(0) : Buffer.from(rest);
    }
    db.prepare("INSERT OR REPLACE INTO files VALUES(?,?,?,?,?)").run(fileId, String(stat.ino), offset, stat.mtimeMs, JSON.stringify(state));
  } finally {
    fs.closeSync(fd);
  }
}

function scan({ directory, home, codexHome, full = false }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "route-usage.sqlite");
  const db = new DatabaseSync(file);
  const status = {};
  const balances = [];
  try {
    fs.chmodSync(file, 0o600);
    db.exec("PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,channel TEXT,session TEXT,stamp INTEGER,data TEXT);" +
      "CREATE INDEX IF NOT EXISTS by_channel ON events(channel,stamp);" +
      "CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,inode TEXT,offset INTEGER,mtime REAL,state TEXT); BEGIN IMMEDIATE");
    for (const [channel, folder] of Object.entries(routers)) {
      try {
        status[channel] = importRouter(db, path.join(home, folder, "cc-switch.db"), channel, full, balances);
      } catch { status[channel] = "error"; }
    }
    status.codex = "absent";
    for (const sub of ["sessions", "archived_sessions"]) {
      const root = path.join(codexHome, sub);
      if (!fs.existsSync(root)) continue;
      if (status.codex === "absent") status.codex = "ready";
      try {
        for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
          if (!entry.isFile() || !/^rollout-.*\.jsonl$/.test(entry.name)) continue;
          try { scanFile(db, path.join(entry.parentPath, entry.name), full); }
          catch { status.codex = "error"; }
        }
      } catch { status.codex = "error"; }
    }
    db.exec("COMMIT");
    const events = db.prepare("SELECT channel,session,stamp,data FROM events ORDER BY stamp").all()
      .map(({ channel, session, stamp, data }) => ({ channel, session, stamp, ...JSON.parse(data) }));
    return { events, status, balances };
  } finally {
    db.close();
  }
}

module.exports = { scan };
