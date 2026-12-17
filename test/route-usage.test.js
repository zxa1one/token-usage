const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { reconcile, pairEvents } = require("../src/lib/route-reconcile");
const { createBalances } = require("../src/lib/route-balances");
const { createCodexModelAttributionState, applyCodexModelEvent } = require("../src/lib/codex-model-attribution");

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "route-usage-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
const hour = "2026-12-11T06:00:00.000Z";
const usage = { total_tokens: 105, input_tokens: 30, cached_input_tokens: 70, output_tokens: 5, conversation_count: 1 };
const original = { ...usage, source: "codex", hour_start: hour, model: "previous" };
const log = { session: "a", stamp: Date.parse(hour), channel: "custom", selected: "previous", model: "actual", usage };
const proxy = { ...log, channel: "zrouter", cost: 0.01 };

test("response model overrides a resumed turn, and resets at the next turn", () => {
  const state = createCodexModelAttributionState({ model: "old" });
  applyCodexModelEvent(state, { type: "token_usage_record", payload: { usage, model: "actual" } });
  assert.equal(state.effectiveModel, "actual");
  applyCodexModelEvent(state, { type: "turn_context", payload: { model: "next" } });
  assert.equal(state.effectiveModel, "next");
});

test("a response crossing a half-hour is attributed once; the source queue is immutable", () => {
  const events = [{ ...proxy, stamp: log.stamp - 1000 }, log];
  const first = reconcile([original], events);
  assert.equal(first.rows.length, 1);
  assert.equal(first.rows[0].model, "actual");
  assert.equal(first.rows[0].total_tokens, 105);
  assert.equal(first.channels[0].routerCost, 0.01);
  assert.equal(first.reassigned, 105);
  assert.equal(original.total_tokens, 105);
  assert.deepEqual(reconcile([original], events), first);
  assert.equal(reconcile(first.rows, events).reassigned, 0);
});

test("same-size requests in one route survive; mirrored databases and parent ids do not double count", () => {
  const { unmatched } = pairEvents([proxy, { ...proxy, channel: "ccSwitch" }, { ...log, session: "child" }]);
  assert.equal(unmatched.length, 0);
  assert.equal(reconcile([], [proxy, proxy]).rows[0].total_tokens, 210);
  assert.equal(reconcile([{ ...original, model: "actual" }], [proxy, proxy]).repaired, 105);
});

test("deleted rollout prefix and routed tail are merged without duplicating other channels", () => {
  const input = [{ ...original, model: "actual" }, original];
  const result = reconcile(input, [proxy, { ...proxy, stamp: proxy.stamp + 2000 }]);
  assert.equal(result.repaired, 105);
  assert.equal(result.rows.reduce((n, row) => n + row.total_tokens, 0), 315);
  assert.equal(result.channels.find(row => row.channel === "local").total_tokens, 105);
});

test("incremental index excludes echoes, failed requests and partial lines; survives removed sources",
  { skip: Number(process.versions.node.split(".")[0]) < 22 }, t => {
    const { DatabaseSync } = require("node:sqlite");
    const { scan } = require("../src/lib/route-ledger");
    const home = fixture(t);
    const options = { home, directory: path.join(home, "tracker"), codexHome: path.join(home, ".codex") };
    const sessions = path.join(options.codexHome, "sessions", "2020", "01", "01");
    fs.mkdirSync(sessions, { recursive: true });
    const file = path.join(sessions, "rollout-a.jsonl");
    const event = JSON.stringify({ type: "event_msg", timestamp: hour, payload: { type: "token_count", info: {
      last_token_usage: { ...usage, input_tokens: 100 }, total_token_usage: { ...usage, input_tokens: 100 },
    } } });
    fs.writeFileSync(file, JSON.stringify({ type: "session_meta", payload: { id: "a" } }) + "\n" +
      "X".repeat(2000000) + "\n" + event.slice(0, 60));
    const dir = path.join(home, ".cc-switch");
    fs.mkdirSync(dir);
    const db = new DatabaseSync(path.join(dir, "cc-switch.db"));
    db.exec("CREATE TABLE proxy_request_logs(request_id, created_at, app_type, model, input_tokens, output_tokens, cache_read_tokens, status_code, session_id, data_source)");
    for (const [id, status, source] of [["one", 200, "proxy"], ["two", 200, "codex_session"], ["three", 429, "proxy"]]) {
      db.prepare("INSERT INTO proxy_request_logs VALUES(?,?,'codex','actual',100,5,70,?,'codex_a',?)")
        .run(id, log.stamp / 1000, status, source);
    }
    db.close();
    const initial = scan(options);
    assert.equal(initial.events.length, 1);
    assert.equal(initial.events[0].cost, null);
    assert.equal(initial.events[0].usage.input_tokens, 30);
    fs.appendFileSync(file, event.slice(60) + "\n");
    const next = scan(options);
    assert.equal(next.events.length, 2);
    assert.equal(pairEvents(next.events).unmatched.length, 0);
    assert.deepEqual(scan({ ...options, full: true }).events, next.events);
    fs.unlinkSync(file);
    fs.rmSync(dir, { recursive: true });
    assert.deepEqual(scan(options).events, next.events);
  });

test("balance endpoints keep credentials private, reject redirects and report zero as low", async t => {
  const directory = fixture(t);
  const accounts = createBalances(directory, async (url, opts) => {
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Authorization, "Bearer example");
    return Response.json({ data: { amount: "0" } });
  });
  const provider = { name: "demo", token: "example", url: "https://example.com/credits", field: "data.amount", threshold: 1 };
  await accounts.save({ action: "save", provider });
  await accounts.refresh();
  assert.equal(accounts.view().values[0].low, true);
  assert.equal(accounts.view().providers[0].token, undefined);
  await assert.rejects(accounts.save({ action: "save", provider: { ...provider, url: "http://example.com" } }));
  await accounts.save({ action: "remove", id: accounts.view().providers[0].id });
  assert.deepEqual(accounts.view().values, []);
});
