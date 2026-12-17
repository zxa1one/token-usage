"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { Worker } = require("node:worker_threads");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { resolveEnvRoot } = require("./scan-roots");
const { writeFileAtomic } = require("./fs");
const { createBalances } = require("./route-balances");
const { computeRowCost, getModelPricingInfo } = require("./pricing");

function collect(options) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "route-worker.js"), { workerData: options });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(Error("scan interrupted")));
  });
}

const channels = { zrouter: "Zrouter", ccSwitch: "CC Switch", openai: "OpenAI", custom: "API", local: "Codex" };
const tokenFields = ["input_tokens", "output_tokens", "cached_input_tokens", "cache_creation_input_tokens",
  "reasoning_output_tokens", "total_tokens", "conversation_count", "extra", "moved"];

function summarize(parts) {
  const groups = new Map();
  for (const part of parts) {
    const key = part.channel + "|" + part.model;
    const row = groups.get(key) || { channel: part.channel, model: part.model, estimate: 0, savings: 0, router: 0, unknown: 0 };
    for (const k of tokenFields) row[k] = (row[k] || 0) + (part[k] || 0);
    const pricing = getModelPricingInfo(part.model, part);
    if (pricing.status === "unpriced") {
      row.estimate = null;
      row.savings = null;
    } else {
      row.estimate += computeRowCost(part);
      row.savings += Math.max(0, pricing.input - pricing.cache_read) * part.cached_input_tokens / 1e6;
    }
    row.router += part.routerCost;
    row.unknown += part.unknown;
    groups.set(key, row);
  }
  return [...groups.values()].sort((a, b) => b.total_tokens - a.total_tokens);
}

function createRouteService({ directory, readRows, home = require("node:os").homedir() }) {
  const codexHome = resolveEnvRoot("codex", { home }) || path.join(home, ".codex");
  const accounts = createBalances(directory);
  let snapshot;
  let pending;
  let revision = 0;
  let error = false;
  let dirty = false;
  let needSync = false;
  let stopped = false;
  let timer;
  let fallback;
  let rateTimer;
  let lastScan = 0;
  const live = require("./live-tasks").createLiveTasks({ home, directory, codexHome });
  let fullScan = 0;
  const watchers = new Map();

  async function notify() {
    revision++;
    await writeFileAtomic(path.join(directory, "routes.signal"), String(Date.now()), { mode: 0o600 });
  }

  async function scan(full) {
    const base = await readRows();
    const result = await collect({ directory, home, codexHome, full, rows: base.filter(r => r.source === "codex") });
    const all = [...base.filter(r => r.source !== "codex"), ...result.rows];
    live.reconcile(result.activity);
    const previousStamp = snapshot?.activity[0]?.stamp;
    const rateExpired = previousStamp && previousStamp + 60000 >= snapshot.updatedAt && previousStamp + 60000 <= Date.now();
    const signature = JSON.stringify(result);
    const changed = !snapshot || (snapshot.base !== base && (base.length || snapshot.base.length)) || signature !== snapshot.signature;
    snapshot = { ...result, base, all, signature, updatedAt: Date.now() };
    error = false;
    if (full) fullScan = Date.now();
    if (changed || full || rateExpired) await notify();
    clearTimeout(rateTimer);
    const expiry = result.activity.at(-1)?.stamp + 60000;
    if (expiry > Date.now()) {
      rateTimer = setTimeout(() => schedule(), Math.max(1000, expiry - Date.now() + 100));
      rateTimer.unref();
    }
  }

  async function update(full = false) {
    if (pending) {
      if (!full) return pending;
      await pending.catch(() => {});
      return update(true);
    }
    lastScan = Date.now();
    dirty = false;
    const sync = needSync;
    needSync = false;
    pending = (async () => {
      if (sync) {
        try {
          await promisify(execFile)(process.execPath, [path.join(__dirname, "../../bin/tracker.js"),
            "sync", "--auto", "--background", "--from-notify", "--source", "codex"],
          { timeout: 30000, windowsHide: true });
        } catch { needSync = true; }
      }
      await scan(full);
    })().catch(err => { error = true; throw err; }).finally(() => {
      pending = null;
      if (dirty) schedule();
    });
    return pending;
  }

  function schedule(sync = false) {
    if (stopped) return;
    needSync ||= sync;
    dirty = true;
    if (timer || pending) return;
    timer = setTimeout(() => {
      timer = null;
      if (dirty) update().catch(() => {});
    }, Math.max(1400, lastScan + 10000 - Date.now()));
    timer.unref();
  }

  function watch() {
    live.watch();
    for (const dir of [directory, path.join(home, ".zrouter"), path.join(home, ".cc-switch"),
      path.join(codexHome, "sessions"), path.join(codexHome, "archived_sessions")]) {
      if (watchers.has(dir) || !fs.existsSync(dir)) continue;
      const sessions = dir.endsWith("sessions");
      try {
        const watcher = fs.watch(dir, { recursive: sessions, persistent: false }, (_, file) => {
          if (!file) return;
          if (sessions && file.endsWith(".jsonl")) schedule(true);
          if (file === "queue.jsonl" || /^cc-switch\.db(-wal)?$/.test(file)) schedule();
        });
        watcher.on("error", () => { watcher.close(); watchers.delete(dir); });
        watchers.set(dir, watcher);
      } catch { /* The periodic pass covers non-watchable volumes. */ }
    }
  }

  async function balances(force) {
    const before = accounts.view().values;
    await accounts.refresh(force);
    if (before !== accounts.view().values && (before.length || accounts.view().values.length)) await notify();
  }

  function start() {
    watch();
    update().catch(() => {});
    balances().catch(() => {});
    fallback = setInterval(() => {
      watch();
      if (!pending) update(Date.now() - fullScan > 86400000 && fullScan !== 0).catch(() => {});
      balances().catch(() => {});
    }, 60000);
    fullScan = Date.now();
    fallback.unref();
  }

  function stop() {
    live.stop();
    stopped = true;
    clearTimeout(timer);
    clearTimeout(rateTimer);
    clearInterval(fallback);
    for (const watcher of watchers.values()) watcher.close();
  }

  function overlay(base) {
    if (!snapshot) return base;
    if (base !== snapshot.base && (base.length || snapshot.base.length)) {
      if (!pending) schedule();
      // Keep corrections for unchanged historical buckets while a live write
      // is being indexed. Only the changed half-hour falls back to raw rows.
      const original = new Map(snapshot.base.filter(r => r.source === "codex").map(r => [r.hour_start + "|" + r.model, r]));
      const changed = new Set();
      for (const row of base) {
        if (row.source !== "codex") continue;
        const key = row.hour_start + "|" + row.model;
        if (original.get(key) !== row) changed.add(row.hour_start);
        original.delete(key);
      }
      for (const row of original.values()) changed.add(row.hour_start);
      return [...base.filter(r => r.source !== "codex" || changed.has(r.hour_start)),
        ...snapshot.rows.filter(r => !changed.has(r.hour_start))];
    }
    return snapshot.all;
  }

  function report(inRange) {
    const { providers, tray, values } = accounts.view();
    const parts = snapshot?.channels.filter(inRange) || [];
    return { revision, providers, tray, balances: [...values, ...(snapshot?.balances || [])],
      rows: summarize(parts), updatedAt: snapshot?.updatedAt, status: snapshot?.status, busy: Boolean(pending),
      error, uncertain: snapshot?.uncertain || 0 };
  }

  function metrics(inRange) {
    if (!snapshot) return {};
    const latest = snapshot.activity[0];
    const { values, tray } = accounts.view();
    const balance = [...values, ...snapshot.balances].find(b => !b.error && (b.unlimited || Number.isFinite(b.remaining)));
    const minute = snapshot.activity.filter(e => e.stamp > Date.now() - 60000)
      .reduce((n, entry) => n + entry.tokens, 0);
    const bins = Array(60).fill(0);
    const now = Date.now();
    for (const event of snapshot.activity) {
      const index = 59 - Math.floor((now - event.stamp) / 1000);
      if (index >= 0 && index < 60) bins[index] += event.tokens;
    }
    const routed = snapshot.channels.filter(r => ["ccSwitch", "zrouter"].includes(r.channel) && inRange(r));
    const routeMetrics = {
      balanceLow: values.some(value => value.low) ? "yes" : "no",
      minuteBins: bins.join(","), minuteStamp: String(now),
      routeModel: latest?.model || "—", routeChannel: channels[latest?.channel] || "—",
      routeBalance: balance?.unlimited ? "∞" : balance ? balance.remaining.toFixed(2) + balance.unit : "—",
      routeRate: Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(minute) + "/m",
      routeCost: routed.length && !routed.some(r => r.unknown) ?
        "$" + routed.reduce((n, r) => n + r.routerCost, 0).toFixed(2) : "—",
    };
    const labels = { ...routeMetrics, todayTokens: "{tokens}", todayCost: "{cost}" };
    return { routeMetrics, routeTray: tray.map(id => labels[id]).join(" · ") };
  }

  async function exportRows() {
    // Export already holds sync.lock. Read the committed queue directly,
    // without waiting on a notification sync that needs the same lock.
    const base = await readRows();
    if (snapshot?.base === base) return snapshot.rows;
    const result = await collect({ directory, home, codexHome, rows: base.filter(r => r.source === "codex") });
    return result.rows;
  }

  async function action(body) {
    if (body.action === "repair") return update(true);
    if (body.action !== "refresh") await accounts.save(body);
    await balances(true);
    await notify();
  }
  return { start, stop, overlay, report, metrics, action, exportRows, refreshLiveTasks: live.refresh };
}

module.exports = { createRouteService, summarize };
