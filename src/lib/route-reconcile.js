"use strict";

const fields = ["total_tokens", "input_tokens", "cached_input_tokens", "cache_creation_input_tokens",
  "output_tokens", "reasoning_output_tokens", "conversation_count"];
const routed = (event) => event.channel === "zrouter" || event.channel === "ccSwitch";
const bucket = (stamp) => new Date(Math.floor(stamp / 1800000) * 1800000).toISOString();

function add(target, usage, sign = 1) {
  for (const field of fields) target[field] = (target[field] || 0) + sign * (usage[field] || 0);
  target.billable_total_tokens = target.total_tokens;
  return target;
}

function fingerprint(event) {
  const { input_tokens, cached_input_tokens, output_tokens } = event.usage;
  return [input_tokens + cached_input_tokens, output_tokens].join("/");
}

// A response and its token_count may straddle a half-hour. Pair one-to-one
// before bucketing. Some relays use a parent id for a child session. In that
// case require a unique timestamp + input + output + cache match.
function pairEvents(events) {
  const candidates = new Map();
  const routes = [];
  for (const event of events) {
    if (!routed(event)) continue;
    const key = fingerprint(event);
    const group = candidates.get(key) || [];
    if (group.some(other => other.channel !== event.channel && other.session && other.session === event.session &&
      other.stamp === event.stamp && other.model === event.model)) continue;
    group.push(event);
    candidates.set(key, group);
    routes.push(event);
  }
  const used = new Set();
  const pairs = [];
  for (const log of events) {
    if (routed(log)) continue;
    const group = candidates.get(fingerprint(log)) || [];
    let match;
    let distance = Infinity;
    for (const route of group) {
      if (used.has(route) || (route.session && route.session !== log.session)) continue;
      const gap = Math.abs(route.stamp - log.stamp);
      if (gap < distance && gap <= (route.session ? 120000 : 3000)) {
        distance = gap;
        match = route;
      }
    }
    if (!match) {
      const exact = group.filter(route => !used.has(route) && Math.abs(route.stamp - log.stamp) < 5000 &&
        route.usage.cached_input_tokens === log.usage.cached_input_tokens && route.usage.total_tokens === log.usage.total_tokens);
      if (exact.length === 1) match = exact[0];
    }
    if (match) used.add(match);
    pairs.push({ log, route: match });
  }
  return { pairs, unmatched: routes.filter(event => !used.has(event)) };
}

// Overlay the immutable hourly queue. A second scan starts from the same
// originals; it cannot add an earlier correction twice.
function reconcile(rows, events) {
  const remaining = new Map();
  const corrected = new Map();
  const channels = new Map();
  const activity = [];
  let repaired = 0;
  let reassigned = 0;
  let uncertain = 0;
  const key = (hour, model) => hour + "|" + model;
  for (const row of rows) {
    if (row.source !== "codex") continue;
    const id = key(row.hour_start, row.model);
    remaining.set(id, { ...row });
    corrected.set(id, { ...row });
  }

  function credit(hour, model, usage, channel, cost = null, extra = 0, moved = 0) {
    const id = key(hour, model) + "|" + channel;
    const part = channels.get(id) || { source: "codex", hour_start: hour, model, channel, routerCost: 0,
      unknown: 0, extra: 0, moved: 0 };
    add(part, usage);
    part.extra += extra;
    part.moved += moved;
    if (cost == null) part.unknown += usage.conversation_count || 0;
    else part.routerCost += cost;
    channels.set(id, part);
  }

  function increase(hour, model, usage) {
    const id = key(hour, model);
    const dest = corrected.get(id) || { source: "codex", model, hour_start: hour };
    corrected.set(id, add(dest, usage));
  }

  const pending = new Map();
  function defer(route, hour) {
    const id = key(hour, route.model);
    if (!pending.has(id)) pending.set(id, []);
    pending.get(id).push({ route, hour });
  }

  const { pairs, unmatched } = pairEvents(events);
  for (const { log, route } of pairs) {
    const hour = bucket(log.stamp);
    const model = route?.model && route.model !== "unknown" ? route.model : log.model;
    const channel = route?.channel || log.channel;
    const usage = log.usage;
    const id = [log.model, log.selected, model].map(name => key(hour, name)).find(candidate => {
      const row = remaining.get(candidate);
      return row && fields.every(field => (row[field] || 0) >= (usage[field] || 0));
    });
    if (!id) {
      if (route) defer(route, hour);
      else if (log.confirmed && !log.fork) defer(log, hour);
      continue;
    }
    const original = remaining.get(id);
    add(original, usage, -1);
    const moved = original.model !== model ? usage.total_tokens : 0;
    if (moved) {
      const source = corrected.get(id);
      add(source, usage, -1);
      increase(hour, model, usage);
      for (const field of Object.keys(source)) {
        const base = field.replace(/^(priority|ultrafast|long_context)_/, "");
        if (base !== field && fields.includes(base)) source[field] = Math.min(source[field], source[base] || 0);
      }
      reassigned += moved;
    }
    credit(hour, model, usage, channel, route?.cost, 0, moved);
    activity.push({ stamp: log.stamp, session: log.session, cost: route?.cost, model, channel, tokens: usage.total_tokens });
  }
  for (const route of unmatched) defer(route, bucket(route.stamp));

  // A deleted rollout may leave an aggregate but no individual records.
  // Consume its exact prefix first. If only an ambiguous partial aggregate
  // survives, use the larger observed total as a floor, never sum both.
  for (const [id, group] of pending) {
    const residual = remaining.get(id);
    group.sort((a, b) => a.route.stamp - b.route.stamp);
    for (const { route, hour } of group) {
      const { usage, channel, model, stamp } = route;
      const covered = Math.min(residual?.total_tokens || 0, usage.total_tokens);
      const extra = usage.total_tokens - covered;
      if (covered && extra) uncertain++;
      if (covered) {
        for (const field of fields) residual[field] = Math.max(0, (residual[field] || 0) - usage[field]);
      }
      if (extra) {
        const delta = { ...usage };
        if (covered) {
          for (const field of fields) delta[field] = Math.floor(usage[field] * extra / usage.total_tokens);
          delta.input_tokens += extra - delta.output_tokens - delta.input_tokens - delta.cached_input_tokens - delta.cache_creation_input_tokens;
          delta.input_tokens = Math.max(0, delta.input_tokens);
        }
        increase(hour, model, delta);
        repaired += extra;
      }
      credit(hour, model, usage, channel, route.cost, extra);
      activity.push({ stamp, session: route.session, cost: route.cost, model, channel, tokens: usage.total_tokens });
    }
  }
  for (const row of remaining.values()) {
    if (row.total_tokens > 0) credit(row.hour_start, row.model, row, "local");
  }
  const result = [...corrected.values()].filter(row => row.total_tokens > 0);
  const cutoff = Date.now() - 60000;
  activity.sort((a, b) => b.stamp - a.stamp);
  return { rows: result, channels: [...channels.values()], repaired, reassigned, uncertain,
    activity: activity.filter((event, index) => index === 0 || event.stamp > cutoff) };
}

module.exports = { reconcile, pairEvents };
