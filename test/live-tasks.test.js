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
