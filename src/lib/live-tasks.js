"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { fileURLToPath } = require("node:url");
const { writeFileAtomic } = require("./fs");
const { consumeUsageDelta, createUsageDeltaState } = require("./codex-token-usage");
const { resolveAntigravityBrainDirs } = require("./rollout");
const { resolveEnvRoot } = require("./scan-roots");

const hash = value => crypto.createHash("sha256").update(value).digest("hex").slice(0, 32);
const terminal = new Set(["completed", "failed", "interrupted"]);
const states = new Set(["thinking", "reading", "editing", "running", "searching", "testing",
  "waiting", "responding", "unknown", ...terminal]);
const names = { zrouter: "Zrouter", ccSwitch: "CC Switch", openai: "OpenAI" };

function query(file, sql, ...params) {
  if (!fs.existsSync(file)) return [];
  let db;
  try {
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(file, { readOnly: true });
    return db.prepare(sql).all(...params);
  } catch {
    // Desktop stores are optional and their schemas vary by version.
    return null;
  } finally {
    db?.close();
  }
}

// Desktop can publish a turn before the first rollout write. Cloud threads
// can have only a user-activity timestamp, which is never proof of execution.
function desktopTasks(codexHome, now) {
  const rows = new Map();
  const isThread = id => typeof id === "string" && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
  const activity = query(path.join(codexHome, ".codex-global-state.sqlite"),
    "SELECT value FROM settings WHERE key='thread-user-activity-times-v1' AND length(value)<1048576");
  const active = query(path.join(codexHome, "sqlite/codex.db"),
    "SELECT thread_id, observed_at_ms FROM active_chat_turns ORDER BY observed_at_ms DESC LIMIT 64");
  for (const record of activity || []) {
    let entries;
    try { entries = Object.entries(JSON.parse(record.value)); } catch { continue; }
    for (const [identity, updated] of entries) {
      if (!Number.isSafeInteger(updated) || updated > now || now - updated >= 600000) continue;
      let pair;
      try { pair = JSON.parse(identity); } catch { continue; }
      if (!Array.isArray(pair) || pair[0] !== "durable" || !isThread(pair[1])) continue;
      const thread = pair[1];
      rows.set(thread, { id: hash("codex:recent:" + thread), client: "codex", thread,
        updated, status: "recent", cloud: true, tokens: 0 });
    }
  }
  for (const { thread_id: thread, observed_at_ms: updated } of active || []) {
    if (!isThread(thread) || !Number.isSafeInteger(updated) || updated > now || now - updated >= 3600000) continue;
    rows.set(thread, { id: hash("codex:desktop:" + thread + ":" + updated), client: "codex", thread,
      updated, status: "active", cloud: rows.has(thread), tokens: 0 });
  }
  return { rows, retry: !activity || !active };
}

const summaryDB = "conversation_summaries.db";

function antigravityProject(uris) {
  try {
    const roots = JSON.parse(uris);
    if (Array.isArray(roots) && typeof roots[0] === "string") {
      return path.basename(fileURLToPath(roots[0])).slice(0, 64);
    }
  } catch { /* Some conversations have no local workspace. */ }
}

// On cold attach, a RUNNING summary may still have the last turn's times.
// Consult a bounded transcript tail for the input timestamp only. The
// transcript never determines whether the conversation is running.
function antigravityInputTime(dir, key) {
  if (!/^[a-f0-9-]{36}$/i.test(key)) return 0;
  const file = path.join(dir, "brain", key, ".system_generated/logs/transcript.jsonl");
  let fd;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return 0;
    const size = Math.min(stat.size, 128 * 1024);
    const bytes = Buffer.alloc(size);
    fd = fs.openSync(file, "r");
    const length = fs.readSync(fd, bytes, 0, size, stat.size - size);
    for (const line of bytes.toString("utf8", 0, length).split("\n").reverse()) {
      if (!line.includes('"USER_INPUT"')) continue;
      try {
        const step = JSON.parse(line);
        if (step.type === "USER_INPUT") return Date.parse(step.created_at) || 0;
      } catch { /* The first or last record can be partial. */ }
    }
  } catch { /* The transcript is optional. */ }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return 0;
}

// Only fetch active conversations and the ones we saw running, so a cold
// start never replays old completions. Never select titles or message data.
function refreshAntigravity(store, now) {
  const file = path.join(store.dir, summaryDB);
  if (!fs.existsSync(file)) {
    store.tasks.clear();
    store.scannedAt = 0;
    return true;
  }
  const rows = query(file, `
    SELECT conversation_id, status, killed, not_fully_idle, last_modified_time,
           last_user_input_time, workspace_uris
    FROM conversation_summaries
    WHERE nesting_depth = 0 AND parent_conversation_id = ''
      AND (status IN ('CASCADE_RUN_STATUS_RUNNING', 'CASCADE_RUN_STATUS_BUSY')
           OR (status = 'CASCADE_RUN_STATUS_IDLE' AND not_fully_idle = 1)
           OR conversation_id IN (SELECT value FROM json_each(?)))
    ORDER BY last_modified_time DESC LIMIT 128`, JSON.stringify([...store.tasks.keys()]));
  if (!rows) return false;

  const next = new Map();
  for (const row of rows) {
    const key = row.conversation_id;
    if (!key || typeof key !== "string") continue;
    const previous = store.tasks.get(key);
    // The planner can be idle while its background steps are still running.
    const active = !row.killed && (row.status === "CASCADE_RUN_STATUS_RUNNING" ||
      row.status === "CASCADE_RUN_STATUS_BUSY" ||
      (row.status === "CASCADE_RUN_STATUS_IDLE" && row.not_fully_idle === 1));
    if (!active) {
      if (!previous || now - previous.updated >= 3600000) continue;
      const interrupted = row.killed || row.status === "CASCADE_RUN_STATUS_CANCELING";
      if (!interrupted && row.status !== "CASCADE_RUN_STATUS_IDLE") continue;
      const ended = terminal.has(previous.status) ? previous : {
        ...previous, status: interrupted ? "interrupted" : "completed", updated: now,
      };
      if (now - ended.updated < 15000) next.set(key, ended);
      continue;
    }

    // Antigravity can flip IDLE to RUNNING before replacing the timestamps
    // of the previous turn, even when resuming a days-old conversation.
    const ongoing = previous?.status === "active";
    let input = Date.parse(row.last_user_input_time) || 0;
    if (!store.scannedAt) input = Math.max(input, antigravityInputTime(store.dir, key));
    const modified = Date.parse(row.last_modified_time) || 0;
    let updated = Math.max(modified, input);
    if (updated > now) continue;
    let start = input > 0 ? input : undefined;
    if (ongoing) {
      updated = Math.max(previous.updated, updated);
      start = previous.start;
    } else if (store.scannedAt && input < store.scannedAt) {
      start = now;
      updated = now;
    }
    // Keep stale RUNNING rows in memory so subsequent scans don't mistake
    // them for new transitions. The normal one-hour expiry hides them.
    next.set(key, {
      id: ongoing ? previous.id : hash("antigravity:" + key + ":" + (start || updated)),
      client: "antigravity", project: antigravityProject(row.workspace_uris),
      start, updated, status: "active", tokens: 0,
    });
  }
  store.tasks = next;
  store.scannedAt = now;
  return true;
}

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
  const geminiHome = process.env.GEMINI_HOME || path.join(home, ".gemini");
  const antigravity = resolveAntigravityBrainDirs(geminiHome).map(brain => ({
    dir: path.dirname(brain), tasks: new Map(), scannedAt: 0,
  }));
  const sessions = new Map();
  const files = new Map();
  const watches = new Map();
  const timers = new Map();
  const codexFiles = new Map();
  const discovering = new Set();
  let desktop = new Map();
  let desktopTimer;
  let retries = 0;
  let writing = Promise.resolve();
  let last = "";
  let stopped = false;
  let activity = [];

  function publish(force = false) {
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
    for (const [thread, row] of desktop) {
      const local = rows.find(task => task.thread === thread);
      if (local && (!terminal.has(local.status) || local.updated >= row.updated)) continue;
      if (Date.now() - row.updated >= (row.status === "recent" ? 600000 : 3600000)) continue;
      if (local) rows.splice(rows.indexOf(local), 1);
      rows.push(row);
    }
    // Different Antigravity installs can contain the same conversation.
    const summaries = new Map();
    for (const store of antigravity) {
      for (const [key, task] of store.tasks) {
        if (sessions.get("antigravity:" + key)?.task) continue;
        if (Date.now() - task.updated >= (terminal.has(task.status) ? 15000 : 3600000)) continue;
        const existing = summaries.get(key);
        if (!existing || task.updated > existing.updated) summaries.set(key, task);
      }
    }
    rows.push(...summaries.values());
    const data = JSON.stringify(rows.sort((a, b) => b.updated - a.updated).slice(0, 64));
    if (stopped || (!force && data === last)) return writing;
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

  async function discover(client, dir, immediate = false) {
    const folder = await fs.promises.opendir(dir);
    for await (const entry of folder) {
      if (stopped) break;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && client !== "zxacode") {
        await discover(client, file, immediate).catch(() => {});
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        const stat = await fs.promises.lstat(file).catch(() => null);
        if (stopped || !stat?.isFile()) continue;
        if (client === "codex") followCodexFile(file, stat);
        const cursor = files.get(file);
        if (cursor?.ino === stat.ino && cursor.offset === stat.size) continue;
        if (Date.now() - stat.mtimeMs > 3600000) continue;
        if (immediate) {
          try { read(client, file); } catch { /* The next scan can retry a concurrent replacement. */ }
        } else {
          enqueue(client, file);
        }
      }
    }
  }

  function refreshDesktop(force = false) {
    if (stopped) return;
    const now = Date.now();
    const result = desktopTasks(codexHome, now);
    let retry = result.retry;
    for (const store of antigravity) {
      if (!refreshAntigravity(store, now)) retry = true;
    }
    if (!result.retry || retries >= 3) desktop = result.rows;
    if (retry && retries < 3) {
      retries++;
      scheduleDesktop();
    } else {
      retries = 0;
    }
    return publish(force);
  }

  function scheduleDesktop() {
    if (desktopTimer || stopped) return;
    desktopTimer = setTimeout(() => {
      desktopTimer = null;
      refreshDesktop();
    }, 250).unref();
  }

  // On macOS directory events can wait for SQLite to close its WAL.
  // Track the open file as well and reattach after rotation.
  function followStore(file) {
    if (stopped || watches.has(file) || !fs.existsSync(file)) return;
    try {
      const watcher = fs.watch(file, { persistent: false }, event => {
        if (event === "rename") close();
        scheduleDesktop();
      });
      function close() {
        watcher.close();
        if (watches.get(file) === watcher) watches.delete(file);
      }
      watcher.on("error", close);
      watches.set(file, watcher);
      // Recheck once after registration to cover the first write racing fs.watch.
      scheduleDesktop();
    } catch { /* The parent directory watcher can retry. */ }
  }

  function watchDesktop(dir, name) {
    followStore(path.join(dir, name));
    followStore(path.join(dir, name + "-wal"));
    if (stopped || watches.has(dir) || !fs.existsSync(dir)) return;
    try {
      const watcher = fs.watch(dir, { persistent: false }, (_, file) => {
        if (!file || file === name || file === name + "-wal") {
          followStore(path.join(dir, name));
          followStore(path.join(dir, name + "-wal"));
          scheduleDesktop();
        }
        if (dir === codexHome && file === "sqlite") {
          watchDesktop(path.join(codexHome, "sqlite"), "codex.db");
          scheduleDesktop();
        }
      });
      watcher.on("error", () => { watcher.close(); watches.delete(dir); });
      watches.set(dir, watcher);
    } catch { /* Reattach on maintenance or manual refresh. */ }
  }

  function watchStores() {
    for (const store of antigravity) watchDesktop(store.dir, summaryDB);
    watchDesktop(codexHome, ".codex-global-state.sqlite");
    watchDesktop(path.join(codexHome, "sqlite"), "codex.db");
  }

  function watch() {
    watchStores();
    refreshDesktop();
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
    async refresh() {
      watchStores();
      await discover("codex", path.join(codexHome, "sessions"), true).catch(() => {});
      await refreshDesktop(true);
    },
    reconcile(events) { activity = events; return publish(); },
    stop() {
      stopped = true;
      clearTimeout(desktopTimer);
      for (const watcher of watches.values()) watcher.close();
      for (const entry of codexFiles.values()) entry.close();
      for (const timer of timers.values()) clearTimeout(timer);
    },
  };
}

module.exports = { createLiveTasks, sessionState, parseEvent };
