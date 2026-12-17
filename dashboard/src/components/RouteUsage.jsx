import React, { useEffect, useRef, useState } from "react";
import { copy } from "../lib/copy";
import { getLocalApiAuthHeaders, clearLocalApiAuthToken } from "../lib/local-api-auth";
import { triggerLocalSync } from "../lib/api";
import { Button } from "../ui/components/Button.jsx";
import { SectionCard, SETTINGS_INPUT_CLASS } from "./settings/Controls.jsx";

const text = key => copy(`route.${key}`);
const channelName = key => ({ zrouter: "Zrouter", ccSwitch: "CC Switch", codex: "Codex" })[key] || text(key);
const count = n => n.toLocaleString();
const usd = n => n == null ? "—" : n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const ratio = (n, total) => total ? (n * 100 / total).toFixed(1) + "%" : "—";
const buttons = "flex flex-wrap items-center gap-2";
const muted = "text-xs text-oai-gray-500 dark:text-oai-gray-400";
const routed = row => ["zrouter", "ccSwitch"].includes(row.channel);

async function request(query, body, retry = true) {
  const response = await fetch("/api/route-usage?" + query, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...await getLocalApiAuthHeaders() },
    cache: "no-store",
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 401 && retry) {
    clearLocalApiAuthToken();
    return request(query, body, false);
  }
  if (!response.ok) throw Error("route");
  return response.json();
}

function useRoutes(query = "", onChange) {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const change = useRef(onChange);
  const active = useRef(false);
  change.current = onChange;
  useEffect(() => {
    let stopped = false;
    let loading = false;
    let revision;
    setData(null);
    async function load() {
      if (document.hidden || loading || active.current) return;
      loading = true;
      try {
        const next = await request(query);
        if (stopped || active.current) return;
        if (revision !== undefined && revision !== next.revision) change.current?.();
        revision = next.revision;
        setData(next);
      } catch {
        if (!stopped) setMessage("failed");
      } finally { loading = false; }
    }
    load();
    const timer = setInterval(load, 8000);
    document.addEventListener("visibilitychange", load);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [query]);

  async function run(action, args = {}) {
    active.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (action === "repair") await triggerLocalSync();
      const result = await request(query, { action, ...args });
      setData(result);
      if (action === "repair") setMessage("done");
      return true;
    } catch { setMessage("failed"); return false; }
    finally { setBusy(false); active.current = false; }
  }
  return { data, busy, run, message };
}

function Balances({ items }) {
  return items.map((item, index) => (
    <div key={item.id || index} role={item.low ? "alert" : undefined}
      className={"flex flex-wrap items-center justify-between gap-2 py-2 text-sm " + (item.low ? "text-red-500" : "")}>
      <span>{item.name} {item.low && text("low")}</span>
      <strong className="tabular-nums">{item.error ? text("error") : item.unlimited ? "∞" :
        item.remaining == null ? "—" : count(item.remaining) + " " + item.unit}</strong>
    </div>
  ));
}

function Stats({ entries }) {
  return <dl className="grid grid-cols-2 gap-3 py-3 sm:grid-cols-3">
    {entries.map(([key, value]) => <div key={key}>
      <dt className={muted}>{text(key)}</dt>
      <dd className="mt-1 break-words text-sm font-medium tabular-nums">{value}</dd>
    </div>)}
  </dl>;
}

export function RouteUsage({ from, to, timeZone, onChange }) {
  const query = new URLSearchParams({ from, to, tz: timeZone || "UTC" }).toString();
  const { data, message } = useRoutes(query, onChange);
  const [filter, setFilter] = useState("");
  if (!data) { return message ? <p role="alert">{text(message)}</p> : null; }
  const options = [...new Set(data.rows.map(r => r.channel))];
  const current = options.includes(filter) ? filter : "";
  const rows = data.rows.filter(row => !current || current === row.channel);
  const sum = (key, list = rows) => list.reduce((total, r) => total + r[key], 0);
  const routes = rows.filter(routed);
  const priced = routes.filter(r => !r.unknown && r.estimate != null);
  const saved = sum("estimate", priced) - sum("router", priced);
  const input = sum("input_tokens") + sum("cached_input_tokens");
  const alerts = data.balances.filter(b => b.low);
  const unhealthy = data.error || Object.values(data.status || {}).some(v => { return ["error", "unsupported"].includes(v); });
  if (!rows.length && !alerts.length && !unhealthy) return null;
  return <div className="mt-3 rounded-xl border border-oai-gray-200 bg-white px-4 dark:border-oai-gray-800 dark:bg-oai-gray-900">
    <Balances items={alerts} />
    {unhealthy && <p role="alert" className="py-2 text-sm text-red-500">{text("settings")} · {text("error")}</p>}
    <details>
      <summary className="cursor-pointer py-3 text-sm font-medium">
        {text("title")} <span className={muted}>{count(sum("total_tokens", data.rows))} · {text("hit")} {ratio(sum("cached_input_tokens", data.rows), sum("input_tokens", data.rows) + sum("cached_input_tokens", data.rows))}</span>
      </summary>
      <div className={buttons}>
        {["", ...options].map(id => <Button key={id} size="sm" variant={id === current ? "primary" : "secondary"}
          aria-pressed={id === current} onClick={() => setFilter(id)}>{id ? channelName(id) : text("all")}</Button>)}
      </div>
      <Stats entries={[
        ["total", count(sum("total_tokens"))], ["count", count(sum("conversation_count"))], ["hit", ratio(sum("cached_input_tokens"), input)],
        ["input", count(sum("input_tokens"))], ["read", count(sum("cached_input_tokens"))], ["write", count(sum("cache_creation_input_tokens"))],
        ["output", count(sum("output_tokens"))], ["reason", count(sum("reasoning_output_tokens"))],
        ["cacheSaved", usd(rows.some(r => r.savings == null) ? null : sum("savings"))],
        ["estimate", usd(rows.some(r => r.estimate == null) ? null : sum("estimate"))],
        ["router", usd(!routes.length || sum("unknown", routes) ? null : sum("router", routes))],
        ["saved", priced.length ? usd(saved) + " · " + ratio(saved, sum("estimate", priced)) : "—"],
      ]} />
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-right text-xs tabular-nums">
          <thead className={muted}><tr>{["channel", "count", "total", "estimate", "router"].map(id =>
            <th key={id} className="py-2 pl-3 font-normal first:pl-0 first:text-left">{text(id)}</th>)}</tr></thead>
          <tbody>{rows.map(r => <tr key={r.channel + "/" + r.model} className="border-t border-oai-gray-200 dark:border-oai-gray-800">
            <td className="py-2 text-left">{channelName(r.channel)}<div className={muted}>{r.model}</div></td>
            <td>{count(r.conversation_count)}</td><td>{count(r.total_tokens)}</td><td>{usd(r.estimate)}</td>
            <td>{usd(routed(r) && !r.unknown ? r.router : null)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className={muted + " py-3"}>{text("note")} {sum("unknown", routes) > 0 && text("unknown") + " " + count(sum("unknown", routes))}</p>
    </details>
  </div>;
}

const empty = { name: "", url: "", field: "data.balance", unit: "USD", threshold: "", token: "" };

export function RouteSettings() {
  const { data, busy, message, run } = useRoutes();
  const [draft, setDraft] = useState(empty);
  function total(field) { return count(data.rows.reduce((n, row) => n + row[field], 0)); }
  if (!data) { return <p role="status">{text(message || "busy")}</p>; }
  return <div className="space-y-4">
    <SectionCard title={text("health")} action={<Button disabled={busy} size="sm" onClick={() => run("repair")}>{text(busy ? "busy" : "repair")}</Button>}>
      {Object.entries(data.status || {}).map(([source, state]) =>
        <div key={source} className="flex justify-between py-2 text-sm"><span>{channelName(source)}</span><span>{text(state)}</span></div>)}
      <Stats entries={[["extra", total("extra")], ["moved", total("moved")], ["uncertain", count(data.uncertain)]]} />
      <p className={muted + " py-3"}>{text("sync")} · {data.updatedAt ? new Date(data.updatedAt).toLocaleString() : text("busy")}</p>
      {(message || data.error) && <p role="status" className="py-3 text-sm">{text(data.error ? "failed" : message)}</p>}
    </SectionCard>
    <SectionCard title={text("balance")} action={<Button disabled={busy} variant="secondary" size="sm" onClick={() => run("refresh")}>{text("refresh")}</Button>}>
      <Balances items={data.balances} />
      {data.providers.map(item => <div className={buttons + " py-2"} key={item.id}>
        <span className="mr-auto text-sm">{item.name}</span>
        <Button variant="ghost" size="sm" onClick={() => setDraft({ ...item, token: "" })}>{text("edit")}</Button>
        <Button disabled={busy} size="sm" variant="ghost" onClick={async () => {
          if (await run("remove", { id: item.id }) && draft.id === item.id) setDraft(empty);
        }}>{text("remove")}</Button>
      </div>)}
      <form className="grid gap-3 py-4 sm:grid-cols-2" onSubmit={async event => {
        event.preventDefault();
        if (await run("save", { provider: draft })) setDraft(empty);
      }}>
        {Object.keys(empty).map(key => <label key={key} className={muted}>
          {text(key === "token" ? "key" : key)}
          <input className={SETTINGS_INPUT_CLASS + " mt-1"} required={["url", "name", "field"].includes(key)}
            type={({ token: "password", threshold: "number", url: "url" })[key] || "text"} autoComplete="off"
            step={key === "threshold" ? "any" : undefined} min={key === "threshold" ? 0 : undefined}
            value={draft[key] ?? ""} placeholder={key === "token" && draft.configured ? "••••••" : ""}
            onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
        </label>)}
        <p className={muted + " sm:col-span-2"}>{text("instructions")}</p>
        <div className={buttons}>
          <Button type="submit" disabled={busy} size="sm">{text("save")}</Button>
          {draft.id && <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(empty)}>{text("cancel")}</Button>}
        </div>
      </form>
    </SectionCard>
  </div>;
}

export function RouteTray() {
  const { data, run, busy, message } = useRoutes();
  if (!data) { return null; }
  return <div className="mt-5"><SectionCard title={text("tray")}>
    {["todayTokens", "todayCost", "routeChannel", "routeModel", "routeRate", "routeBalance", "routeCost"].map(id => {
      const checked = data.tray.includes(id);
      return <label key={id} className="flex items-center gap-3 py-3 text-sm">
        <input type="checkbox" checked={checked} disabled={busy || (checked && data.tray.length === 1)}
          onChange={() => run("tray", { tray: checked ? data.tray.filter(v => v !== id) : [...data.tray, id] })} />
        {id === "todayTokens" ? copy("menubar.metric.today_tokens") : id === "todayCost" ? copy("menubar.metric.today_cost") : text(id)}
      </label>;
    })}
    {message && <p role="alert">{text(message)}</p>}
  </SectionCard></div>;
}
