"use strict";

const path = require("node:path");
const crypto = require("node:crypto");
const { readJson, writeFileAtomic } = require("./fs");

const slots = ["todayTokens", "todayCost", "routeModel", "routeChannel", "routeBalance", "routeRate", "routeCost"];

function provider(input, previous) {
  const url = new URL(input.url);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash || url.href.length > 1024) throw Error("url");
  const name = String(input.name || "").trim();
  const field = String(input.field || "balance").trim();
  const unit = String(input.unit || "").trim();
  const threshold = input.threshold == null || input.threshold === "" ? null : Number(input.threshold);
  if (!name || name.length > 48 || unit.length > 10 || !/^[\w-]+(\.[\w-]+){0,9}$/.test(field) ||
    (threshold != null && (!Number.isFinite(threshold) || threshold < 0))) throw Error("fields");
  const token = String(input.token || "").trim();
  if (token.length > 4096 || /[\r\n]/.test(token)) throw Error("token");
  return { name, field, unit, threshold, url: url.href, id: previous?.id || crypto.randomUUID(),
    token: token || (previous?.url === url.href && !input.clearToken ? previous.token : "") };
}

async function queryBalance(item, fetcher) {
  const headers = { Accept: "application/json" };
  if (item.token) headers.Authorization = "Bearer " + item.token;
  const result = { id: item.id, name: item.name, unit: item.unit, remaining: null, checkedAt: Date.now() };
  try {
    const response = await fetcher(item.url, { headers, redirect: "error", signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw Error("http");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 65536) throw Error("size");
      chunks.push(chunk);
    }
    let value = JSON.parse(Buffer.concat(chunks).toString());
    for (const key of item.field.split(".")) {
      if (value == null || !Object.hasOwn(value, key)) throw Error("field");
      value = value[key];
    }
    if ((typeof value !== "string" && typeof value !== "number") || !String(value).trim() ||
        !Number.isFinite(Number(value))) throw Error("value");
    result.remaining = Number(value);
    result.low = item.threshold != null && result.remaining <= item.threshold;
  } catch { result.error = true; }
  return result;
}

function createBalances(directory, fetcher = fetch) {
  const file = path.join(directory, "route-providers.json");
  let config = { providers: [], tray: ["todayTokens", "todayCost"] };
  let values = [];
  let last = 0;
  let pending;
  let saving = false;
  const init = readJson(file).then(saved => {
    if (Array.isArray(saved?.providers) && Array.isArray(saved.tray)) config = saved;
  });

  async function save(body) {
    await init;
    if (saving) throw Error("busy");
    saving = true;
    try {
      const next = structuredClone(config);
      if (body.action === "tray") {
        if (!Array.isArray(body.tray) || !body.tray.length || body.tray.length > slots.length ||
            !body.tray.every(id => slots.includes(id))) throw Error("tray");
        next.tray = [...new Set(body.tray)];
      } else if (body.action === "remove") {
        next.providers = next.providers.filter(item => item.id !== body.id);
      } else if (body.action === "save") {
        const idx = next.providers.findIndex(item => item.id === body.provider.id);
        const item = provider(body.provider, next.providers[idx]);
        if (idx >= 0) next.providers[idx] = item;
        else next.providers.push(item);
        if (next.providers.length > 12) throw Error("count");
      } else throw Error("action");
      await writeFileAtomic(file, JSON.stringify(next), { mode: 0o600 });
      config = next;
      last = 0;
      pending = null;
      values = values.filter(row => next.providers.some(item => item.id === row.id));
    } finally { saving = false; }
  }

  async function refresh(force = false) {
    await init;
    if (pending) return pending;
    if (!force && Date.now() - last < 300000) return;
    const snapshot = config;
    pending = Promise.all(snapshot.providers.map(item => queryBalance(item, fetcher))).then(rows => {
      if (config === snapshot) {
        values = rows;
        last = Date.now();
        pending = null;
      }
    });
    return pending;
  }
  function view() {
    return { values, tray: config.tray, providers: config.providers.map(({ token, ...item }) =>
      ({ ...item, configured: Boolean(token) })) };
  }
  return { save, refresh, view };
}

module.exports = { createBalances };
