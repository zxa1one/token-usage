"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { writeFileAtomic } = require("./fs");
const { consumeUsageDelta, createUsageDeltaState } = require("./codex-token-usage");
const { resolveEnvRoot } = require("./scan-roots");

const hash = value => crypto.createHash("sha256").update(value).digest("hex").slice(0, 32);
const terminal = new Set(["completed", "failed", "interrupted"]);
const states = new Set(["thinking", "reading", "editing", "running", "searching", "testing",
  "waiting", "responding", "unknown", ...terminal]);
const names = { zrouter: "Zrouter", ccSwitch: "CC Switch", openai: "OpenAI" };

function operation(name, args) {
  if (/edit|write|patch|replace/i.test(name)) return "editing";
  if (/read|view|list_files/i.test(name)) return "reading";
  if (/search|grep|glob|find/i.test(name)) return "searching";
  // Classify in memory. Never return the command or its arguments.
  const command = typeof args === "string" ? args : args?.command;
  if (typeof command === "string" && /\b(test|pytest|vitest|jest|xctest)\b/.test(command)) return "testing";
  return "running";
}

function sessionState() {
  return { delta: createUsageDeltaState(), seen: new Set() };
}

function parseEvent(state, client, entry) {
  const stamp = typeof entry.time === "number" ? entry.time :
    typeof entry.timestamp === "number" ? entry.timestamp : Date.parse(entry.timestamp);
  const p = entry.payload || entry.data || entry;
  const kind = entry.type === "event_msg" || entry.type === "response_item" ? p.type : entry.type;
  if (kind === "session_meta" || kind === "session/header") {
    state.session = p.id;
    state.cwd = p.cwd;
    return;
  }
  if (!Number.isFinite(stamp) || stamp < 1e12 || stamp > Date.now() + 60000) return;
  const session = entry.sessionId || entry.session_id || state.session;
  const project = p.cwd || entry.cwd || entry.directory || state.cwd;
  if (typeof project === "string") state.project = path.basename(project).slice(0, 64);
  const model = p.model || entry.message?.model || p.message?.source?.model;
  if (typeof model === "string" && /^[\w.:/-]{1,96}$/.test(model)) state.model = model;

  let status;
  let tokens = 0;
  let begin = false;
  const isToolResult = entry.message?.content?.some?.(item => item.type === "tool_result");
  const hook = entry.hook_event_name;
  if (["task_started", "turn_started", "task_start", "turn/start"].includes(kind) ||
      hook === "UserPromptSubmit" || (kind === "user/message" && !p.source?.kind) ||
      (kind === "user" && !isToolResult && !entry.isMeta)) {
    begin = true;
    status = "thinking";
  } else if (["task_complete", "turn_completed", "task_completed", "turn/end"].includes(kind) || hook === "Stop") {
    status = "completed";
  } else if (kind === "turn_aborted" || kind === "task_interrupted") {
    status = "interrupted";
  } else if (kind === "task_failed" || kind === "turn_failed" || hook === "StopFailure") {
    status = "failed";
  } else if (["exec_approval_request", "apply_patch_approval_request", "request_user_input", "permission_request"].includes(kind) ||
             hook === "PermissionRequest" || (hook === "Notification" && entry.notification_type === "permission_prompt")) {
    status = "waiting";
  } else if (["function_call", "custom_tool_call", "exec_command_begin", "tool/call"].includes(kind) || hook === "PreToolUse") {
    status = operation(p.name || entry.tool_name || "", p.arguments || entry.tool_input || p.command?.join?.(" "));
  } else if (["function_call_output", "custom_tool_call_output", "exec_command_end", "reasoning", "step/start"].includes(kind) ||
             isToolResult || hook === "PostToolUse") {
    status = "thinking";
  } else if (kind === "item_completed" && p.item?.type === "ContextCompaction") {
    status = "thinking";
  } else if (kind === "agent_message" || kind === "assistant/chunk" ||
             (kind === "item_completed" && p.item?.type === "AgentMessage")) {
    status = "responding";
  } else if (kind === "assistant" || kind === "assistant/message") {
    const msg = entry.message || p.message;
    const tool = msg?.content?.find?.(block => block.type === "tool_use");
    const usage = msg?.usage || p.usage;
    if (usage && msg?.id && !state.seen.has(msg.id)) {
      state.seen.add(msg.id);
      tokens = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
        .reduce((sum, key) => sum + (Number(usage[key]) || 0), 0);
    }
    status = tool ? operation(tool.name, tool.input) : msg?.stop_reason === "end_turn" ? "completed" : "responding";
  } else if (kind === "token_count" && p.info) {
    const delta = consumeUsageDelta(state.delta, p.info.last_token_usage, p.info.total_token_usage);
    if (p.info.last_token_usage) tokens = delta?.total_tokens || 0;
  } else if (client === "zxacode" && entry.app === "zcode") {
    tokens = Number(entry.inputTokens) + Number(entry.outputTokens);
  } else if (states.has(entry.status)) {
    status = entry.status;
  }
  if (!status && !tokens) return;
  let task = state.task;
  if (task && stamp < task.updated) return;
  if (begin || (!task && status && !terminal.has(status))) {
    const id = hash(client + ":" + session + ":" + stamp);
    task = state.task = { id, client, start: begin ? stamp : null, updated: stamp,
      status, tokens: 0, project: state.project };
    if (client === "codex" && typeof session === "string" && /^[0-9a-f-]{36}$/i.test(session)) {
      task.thread = session;
    }
    state.seen.clear();
  }
  if (!task || (terminal.has(task.status) && !begin)) return;
  if (state.model) task.model = state.model;
  if (state.project) task.project = state.project;
  if (Number.isSafeInteger(tokens) && tokens > 0 && task.start) task.tokens += tokens;
  if (status) {
    task.status = status;
    task.updated = stamp;
  }
}

function createLiveTasks({ home, directory, codexHome }) {
  const claude = resolveEnvRoot("claude", { home }) || path.join(home, ".claude");
  const zxa = process.env.TOKENTRACKER_ZXACODE_HOME || process.env.ZXACODE_HOME || process.env.ZCODE_HOME || path.join(home, ".zcode");
  const roots = [
    ["codex", path.join(codexHome, "sessions")], ["claude", path.join(claude, "projects")],
    ["deepseek", path.join(home, ".dsh/sessions")], ["zxacode", zxa],
    ["hooks", path.join(directory, "task-events")],
  ];
  const sessions = new Map();
  const files = new Map();
  const watches = new Map();
  const timers = new Map();
  const codexFiles = new Map();
  const discovering = new Set();
  let writing = Promise.resolve();
  let last = "";
  let stopped = false;
  let activity = [];

  function publish() {
    const rows = [];
    for (const [key, state] of sessions) {
      const task = state.task;
      if (!task) continue;
      const age = Date.now() - task.updated;
      if (age > (terminal.has(task.status) ? 15000 : 3600000)) {
        sessions.delete(key);
        continue;
      }
      const row = { ...task };
      if (row.thread && row.start) {
        const id = hash(row.thread);
        const matches = activity.filter(event => event.session === id && event.stamp >= row.start &&
          (!terminal.has(row.status) || event.stamp <= row.updated));
        const latest = matches[0];
        if (latest && names[latest.channel]) row.channel = names[latest.channel];
        if (latest?.model && latest.model !== "unknown") row.model = latest.model;
        const count = matches.reduce((n, event) => n + event.tokens, 0);
        if (count && matches.every(e => Number.isFinite(e.cost)) && count === row.tokens) {
          row.cost = matches.reduce((n, event) => n + event.cost, 0);
        }
      }
      rows.push(row);
    }
    const data = JSON.stringify(rows.sort((a, b) => b.updated - a.updated).slice(0, 64));
    if (stopped || data === last) return writing;
    last = data;
    writing = writing.then(() => writeFileAtomic(path.join(directory, "live-tasks.json"), data, { mode: 0o600 }))
      .catch(() => { last = ""; });
    return writing;
  }

  // macOS can coalesce recursive directory events until the writer closes
  // a rollout. Observe individual files too, including resumed older threads.
  function followCodexFile(file, stat) {
    const existing = codexFiles.get(file);
    if (existing?.ino === stat.ino) {
      existing.mtime = stat.mtimeMs;
      return;
    }
    if (existing) existing.close();
    if (codexFiles.size >= 64) {
      const oldest = [...codexFiles.values()].reduce((a, b) => a.mtime < b.mtime ? a : b);
      if (oldest.mtime >= stat.mtimeMs) return;
      oldest.close();
    }
    try {
      const watcher = fs.watch(file, { persistent: false }, event => {
        if (event === "rename") close();
        enqueue("codex", file);
      });
      function close() {
        watcher.close();
        if (codexFiles.get(file)?.close === close) codexFiles.delete(file);
      }
      watcher.on("error", close);
      codexFiles.set(file, { ino: stat.ino, mtime: stat.mtimeMs, close });
    } catch { /* The metadata pass also covers file descriptor limits. */ }
  }

  function read(client, file) {
    // Bound replay when attaching mid-session; subsequent reads consume complete appended lines.
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || Date.now() - stat.mtimeMs > 3600000) return;
    if (client === "codex") followCodexFile(file, stat);
    const cursor = files.get(file);
    const resume = cursor?.ino === stat.ino && cursor.offset <= stat.size;
    if (cursor && !resume && cursor.sessionKey) sessions.delete(cursor.sessionKey);
    const offset = resume ? cursor.offset : 0;
    if (offset === stat.size) return;
    const replayBytes = client === "codex" ? 32 * 1024 * 1024 : 2 * 1024 * 1024;
    const from = Math.max(offset, stat.size - replayBytes);
    const bytes = Buffer.alloc(stat.size - from);
    const fd = fs.openSync(file, "r");
    let length;
    try { length = fs.readSync(fd, bytes, 0, bytes.length, from); }
    finally { fs.closeSync(fd); }
    const end = bytes.lastIndexOf(10, length - 1) + 1;
    if (!end) return;
    const next = { ino: stat.ino, offset: from + end, sessionKey: resume ? cursor.sessionKey : null };
    files.set(file, next);
    const fallback = path.basename(file, ".jsonl").slice(-36);
    // Resume a large Codex rollout at the current turn, including its start time.
    const marker = client === "codex" ? bytes.lastIndexOf('"type":"task_started"', end - 1) : -1;
    const start = marker > 0 ? bytes.lastIndexOf(10, marker) + 1 : 0;
    for (const line of bytes.toString("utf8", start, end).split("\n")) {
      if (!line || line.length > 512000) continue;
      try {
        const event = JSON.parse(line);
        const source = client === "hooks" ? event.client || "claude" : client;
        if (!["codex", "claude", "zxacode", "deepseek", "gemini", "cursor", "antigravity"].includes(source)) continue;
        const session = event.sessionId || event.session_id || (source === "deepseek" ? path.basename(path.dirname(file)) : fallback);
        if (typeof session !== "string" || session === "provider-test") continue;
        const key = source + ":" + session;
        if (client === "codex") next.sessionKey = key;
        if (!sessions.has(key)) sessions.set(key, { ...sessionState(), session });
        parseEvent(sessions.get(key), source, event);
      } catch { /* Skip malformed or truncated source records. */ }
    }
  }

  function enqueue(client, file) {
    if (!file.endsWith(".jsonl") || timers.has(file) || stopped) return;
    if (client === "zxacode" && !/^(token-usage|task-events)(-.*)?\.jsonl$/.test(path.basename(file))) return;
    timers.set(file, setTimeout(() => {
      timers.delete(file);
      try { read(client, file); } catch { /* Replaced or removed during a write. */ }
      publish();
    }, 180).unref());
  }

  async function discover(client, dir) {
    const folder = await fs.promises.opendir(dir);
    for await (const entry of folder) {
      if (stopped) break;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && client !== "zxacode") {
        await discover(client, file).catch(() => {});
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        const stat = await fs.promises.lstat(file).catch(() => null);
        if (stopped || !stat?.isFile()) continue;
        if (client === "codex") followCodexFile(file, stat);
        const cursor = files.get(file);
        if (cursor?.ino === stat.ino && cursor.offset === stat.size) continue;
        if (Date.now() - stat.mtimeMs <= 3600000) enqueue(client, file);
      }
    }
  }

  function watch() {
    for (const [client, dir] of roots) {
      if (stopped || !fs.existsSync(dir)) continue;
      // Called on attach and by the existing one-minute maintenance timer.
      // Reconcile metadata even if a registered watcher missed a write.
      if (!discovering.has(dir) && (!watches.has(dir) || client === "codex")) {
        discovering.add(dir);
        discover(client, dir).catch(() => {}).finally(() => discovering.delete(dir));
      }
      if (watches.has(dir)) continue;
      try {
        const watcher = fs.watch(dir, { recursive: client !== "zxacode", persistent: false },
          (_, file) => { if (file) enqueue(client, path.join(dir, file)); });
        watcher.on("error", () => { watcher.close(); watches.delete(dir); });
        watches.set(dir, watcher);
      } catch { /* A later refresh can attach when the directory becomes available. */ }
    }
    publish();
  }

  return {
    watch,
    reconcile(events) { activity = events; return publish(); },
    stop() {
      stopped = true;
      for (const watcher of watches.values()) watcher.close();
      for (const entry of codexFiles.values()) entry.close();
      for (const timer of timers.values()) clearTimeout(timer);
    },
  };
}

module.exports = { createLiveTasks, sessionState, parseEvent };
