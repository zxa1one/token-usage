"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
const { createLiveTasks, sessionState, parseEvent } = require("../src/lib/live-tasks");

test("a quiet compile stays active, repeated usage does not count twice, and only lifecycle events finish it", () => {
  const state = sessionState();
  const timestamp = Date.now() - 185000;
  const send = (type, fields = {}, time = timestamp) => parseEvent(state, "codex",
    { type: "event_msg", timestamp: time, payload: { type, ...fields } });
  send("task_started");
  send("function_call", { name: "exec_command", arguments: '{"cmd":"npm test --private"}' });
  const usage = { total_tokens: 120 };
  const info = { total_token_usage: usage, last_token_usage: usage };
  send("token_count", { info });
  send("token_count", { info });
  assert.equal(state.task.tokens, 120);
  assert.equal(state.task.status, "testing");
  assert.equal(state.task.updated, timestamp);
  assert.doesNotMatch(JSON.stringify(state.task), /private|cmd|arguments/);
  send("exec_approval_request", {}, timestamp + 180000);
  assert.equal(state.task.status, "waiting");
  send("task_complete", {}, timestamp + 182000);
  send("token_count", { info }, timestamp + 183000);
  assert.equal(state.task.status, "completed");
  send("task_started", {}, Date.now());
  assert.equal(state.task.tokens, 0);
});

test("Claude, DeepSeek and ZXA lifecycle events can be interleaved without sharing state", () => {
  const claude = sessionState();
  const zxa = sessionState();
  const deepseek = sessionState();
  const timestamp = Date.now();
  parseEvent(claude, "claude", { timestamp, type: "user", message: { content: "private prompt" } });
  parseEvent(zxa, "zxacode", { timestamp, type: "task_started" });
  parseEvent(zxa, "zxacode", { timestamp, app: "zcode", inputTokens: 10, outputTokens: 3 });
  parseEvent(claude, "claude", { timestamp, hook_event_name: "PermissionRequest" });
  parseEvent(deepseek, "deepseek", { time: timestamp, type: "tool/call", data: { name: "read_file" } });
  assert.equal(claude.task.status, "waiting");
  assert.equal(deepseek.task.status, "reading");
  assert.equal(zxa.task.tokens, 13);
  assert.equal(zxa.task.status, "thinking");
  assert.doesNotMatch(JSON.stringify(claude.task), /private prompt/);
});

test("resumed Codex log from an older directory is discovered, including partial appends", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-test-"));
  const codexHome = path.join(home, ".codex");
  const folder = path.join(codexHome, "sessions/2020/03/01");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "rollout-12345678-1234-1234-1234-123456789abc.jsonl");
  const line = type => JSON.stringify({ type: "event_msg", timestamp: Date.now(), payload: { type } });
  fs.writeFileSync(file, line("task_started") + "\n" + line("exec_approval_request"));
  const monitor = createLiveTasks({ home, codexHome, directory: home });
  t.after(() => {
    monitor.stop();
    fs.rmSync(home, { recursive: true, force: true });
  });
  monitor.watch();
  const output = path.join(home, "live-tasks.json");
  async function waitFor(status) {
    for (let i = 0; i < 80; i++) {
      if (fs.existsSync(output) && JSON.parse(fs.readFileSync(output))[0]?.status === status) return;
      await delay(50);
    }
    assert.fail("missing " + status);
  }
  await waitFor("thinking");
  fs.appendFileSync(file, "\n");
  await waitFor("waiting");
  fs.appendFileSync(file, line("task_complete") + "\n");
  await waitFor("completed");
});

test("a resumed Codex writer stays visible when recursive change events are missing", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-open-"));
  const codexHome = path.join(home, ".codex");
  const folder = path.join(codexHome, "sessions/2026/12/04");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "rollout-12345678-1234-1234-1234-123456789abc.jsonl");
  const output = path.join(home, "live-tasks.json");
  const writer = fs.openSync(file, "w");
  const send = (type, fields = {}) => fs.writeSync(writer,
    JSON.stringify({ type: "event_msg", timestamp: Date.now(), payload: { type, ...fields } }) + "\n");
  send("task_started");
  send("task_complete");
  const watch = fs.watch;
  let attached = false;
  t.mock.method(fs, "watch", (target, options, handler) => {
    if (options.recursive) return watch(target, options, () => {});
    if (target === file) attached = true;
    return watch(target, options, handler);
  });
  const monitor = createLiveTasks({ home, codexHome, directory: home });
  t.after(() => {
    monitor.stop();
    fs.closeSync(writer);
    fs.rmSync(home, { recursive: true, force: true });
  });
  monitor.watch();
  async function waitFor(status) {
    for (let i = 0; i < 80; i++) {
      if (attached && fs.existsSync(output)) {
        const [task] = JSON.parse(fs.readFileSync(output));
        if (task?.status === status) return task;
      }
      await delay(50);
    }
    assert.fail("missing " + status);
  }
  await waitFor("completed");
  send("task_started");
  send("custom_tool_call");
  const active = await waitFor("running");
  send("item_completed", { item: { type: "ContextCompaction" } });
  assert.equal((await waitFor("thinking")).id, active.id);
  send("task_complete");
  assert.equal((await waitFor("completed")).id, active.id);
});

test("Codex Desktop cloud activity is separate from confirmed work and manual refresh repairs missed writes", async t => {
  const { DatabaseSync } = require("node:sqlite");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-desktop-"));
  const codexHome = path.join(home, ".codex");
  const sessions = path.join(codexHome, "sessions/2024/02/03");
  fs.mkdirSync(sessions, { recursive: true });
  fs.mkdirSync(path.join(codexHome, "sqlite"));
  const store = new DatabaseSync(path.join(codexHome, ".codex-global-state.sqlite"));
  const turns = new DatabaseSync(path.join(codexHome, "sqlite/codex.db"));
  const monitor = createLiveTasks({ home, directory: home, codexHome });
  t.after(() => {
    monitor.stop();
    store.close();
    turns.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  store.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  turns.exec("PRAGMA journal_mode=WAL; CREATE TABLE active_chat_turns(thread_id TEXT, observed_at_ms INTEGER)");
  const thread = "abcdefab-0000-1234-5678-abcdefabcdef";
  const other = "abcdefab-0000-1234-5678-abcdefabcdee";
  const now = Date.now() - 1000;
  const update = store.prepare("INSERT OR REPLACE INTO settings VALUES ('thread-user-activity-times-v1', ?)");
  const file = path.join(home, "live-tasks.json");
  const read = () => JSON.parse(fs.readFileSync(file));
  const watch = fs.watch;
  t.mock.method(fs, "watch", (dir, options, fn) =>
    watch(dir, options, String(dir).includes("sessions") ? () => {} : fn));
  monitor.watch();
  update.run(JSON.stringify({
    [JSON.stringify(["durable", thread])]: now,
    [JSON.stringify(["durable", other])]: now - 601000,
    [JSON.stringify(["local", other])]: now,
    malformed: now,
  }));
  async function waitFor(status) {
    for (let i = 0; i < 60; i++) {
      if (fs.existsSync(file) && read()[0]?.status === status) return;
      await delay(50);
    }
    assert.fail("missing " + status);
  }
  await waitFor("recent");
  assert.equal(read().length, 1);
  assert.equal(read()[0].cloud, true);
  assert.equal(read()[0].start, undefined);
  turns.prepare("INSERT INTO active_chat_turns VALUES (?, ?)").run(thread, now);
  await waitFor("active");
  turns.exec("DELETE FROM active_chat_turns");
  await waitFor("recent");
  update.run("{}");
  turns.prepare("INSERT INTO active_chat_turns VALUES (?, ?)").run(other, now);
  const log = path.join(sessions, "rollout-" + other + ".jsonl");
  const line = type => JSON.stringify({ type: "event_msg", timestamp: Date.now(), payload: { type } }) + "\n";
  fs.writeFileSync(log, line("task_started") + line("exec_approval_request"));
  await monitor.refresh();
  assert.equal(read().length, 1);
  assert.equal(read()[0].status, "waiting");
  fs.unlinkSync(file);
  await monitor.refresh();
  assert.equal(read()[0].status, "waiting");
  fs.appendFileSync(log, line("task_complete"));
  await monitor.refresh();
  assert.equal(read()[0].status, "completed");
});

test("Antigravity follows live WAL changes, resumed turns and manual refresh without replaying idle history", async t => {
  const { DatabaseSync } = require("node:sqlite");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "monitor-antigravity-"));
  const dir = path.join(home, ".gemini/antigravity");
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "conversation_summaries.db"));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY, status TEXT, last_modified_time DATETIME,
      last_user_input_time DATETIME, nesting_depth INTEGER, parent_conversation_id TEXT DEFAULT '',
      killed NUMERIC DEFAULT 0, not_fully_idle NUMERIC DEFAULT 0,
      workspace_uris TEXT, title TEXT DEFAULT 'private prompt', preview TEXT DEFAULT 'private code'
    )`);
  const insert = db.prepare(`INSERT INTO conversation_summaries
    (conversation_id, status, last_modified_time, last_user_input_time, nesting_depth, workspace_uris)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const now = Date.now() - 2000;
  function add(id, status, time = now, depth = 0) {
    const date = new Date(time).toISOString().replace("T", " ").replace("Z", "123+00:00");
    insert.run(id, "CASCADE_RUN_STATUS_" + status, date, date, depth,
      JSON.stringify(["file:///private/work/" + id + "%20project"]));
  }
  add("old", "RUNNING", now - 7200000);
  add("idle", "IDLE", now - 86400000);
  add("child", "RUNNING", now, 1);
  const cold = "abcdefab-0000-1234-5678-abcdefabcdef";
  const logs = path.join(dir, "brain", cold, ".system_generated/logs");
  fs.mkdirSync(logs, { recursive: true });
  fs.writeFileSync(path.join(logs, "transcript.jsonl"), JSON.stringify({
    type: "USER_INPUT", created_at: new Date(now).toISOString(), content: "private prompt",
  }) + "\n");
  add(cold, "RUNNING", now - 86400000);
  add("one", "RUNNING");
  add("two", "BUSY");
  db.exec("UPDATE conversation_summaries SET not_fully_idle = 1 WHERE status LIKE '%RUNNING'");
  const monitor = createLiveTasks({ home, directory: home, codexHome: path.join(home, ".codex") });
  t.after(() => {
    monitor.stop();
    db.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const file = path.join(home, "live-tasks.json");
  const read = () => JSON.parse(fs.readFileSync(file));
  async function waitFor(project, status) {
    for (let i = 0; i < 80; i++) {
      const task = read().find(row => row.project === project);
      if (task?.status === status) return task;
      await delay(50);
    }
    assert.fail("missing " + project + " " + status);
  }
  monitor.watch();
  await monitor.refresh();
  const first = read();
  assert.deepEqual(first.map(row => row.project).sort(), [cold + " project", "one project", "two project"]);
  assert.ok(first.every(row => row.client === "antigravity" && row.status === "active" &&
    row.start === now && row.tokens === 0));
  assert.doesNotMatch(JSON.stringify(first), /private|prompt|preview|workspace_uris|conversation_id/);

  // Real summaries change status before updating the old turn's timestamps.
  const resumedAt = Date.now();
  db.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_RUNNING' WHERE conversation_id='idle'");
  const resumed = await waitFor("idle project", "active");
  assert.ok(resumed.start >= resumedAt);
  assert.equal(read().length, 4);
  db.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_IDLE', not_fully_idle=1 WHERE conversation_id='idle'");
  await monitor.refresh();
  assert.deepEqual(read().find(task => task.project === "idle project"), resumed);
  db.exec("UPDATE conversation_summaries SET not_fully_idle=0 WHERE conversation_id='idle'");
  const finished = await waitFor("idle project", "completed");
  assert.equal(finished.id, resumed.id);
  db.exec("UPDATE conversation_summaries SET killed=1 WHERE conversation_id='two'");
  await monitor.refresh();
  assert.equal(read().find(task => task.project === "two project").status, "interrupted");
  assert.deepEqual(read().find(task => task.project === "idle project"), finished);
  db.exec("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_RUNNING' WHERE conversation_id='idle'");
  await monitor.refresh();
  assert.notEqual(read().find(task => task.project === "idle project").id, resumed.id);
});
