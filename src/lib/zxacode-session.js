const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MIN_ZXACODE_TIMESTAMP_MS = Date.UTC(2020, 0, 1);

function toNonNegativeInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function toUtcHalfHourStart(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const floored = Math.floor(ms / (30 * 60 * 1000)) * (30 * 60 * 1000);
  return new Date(floored).toISOString();
}

function resolveZxaCodeHome(env = process.env) {
  const override = env.TOKENTRACKER_ZXACODE_HOME || env.ZXACODE_HOME || env.ZCODE_HOME;
  if (override && String(override).trim()) return path.resolve(String(override).trim());
  const home = env.HOME || os.homedir();
  return path.join(home, ".zcode");
}

function resolveZxaCodeUsageFiles(env = process.env) {
  const root = resolveZxaCodeHome(env);
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name === "token-usage.jsonl" || /^token-usage-\d{4}-\d{2}\.jsonl$/.test(entry.name)) {
      files.push(path.join(root, entry.name));
    }
  }
  return files.sort();
}

function readZxaCodeSessionMeta(zcodeHome, sessionId) {
  if (!sessionId || /[\\/\0]/.test(sessionId)) return null;
  const sessionFile = path.join(zcodeHome, "sessions", `${sessionId}.json`);
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    let editTurns = 0;
    let userTurns = 0;
    if (Array.isArray(parsed.messages)) {
      for (const msg of parsed.messages) {
        if (msg?.role === "user") userTurns += 1;
        if (msg?.role === "assistant" && Array.isArray(msg.parts)) {
          if (msg.parts.some((p) => p?.type === "tool" && (p.name === "edit_file" || p.name === "write_file") && p.status === "completed")) {
            editTurns += 1;
          }
        }
      }
    }
    return {
      file: sessionFile,
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : null,
      directory: typeof parsed.directory === "string" && parsed.directory.trim() ? parsed.directory.trim() : null,
      userTurns,
      editTurns,
    };
  } catch {
    return null;
  }
}

function zxaCodeSessionDependencies(usageFiles, env = process.env) {
  const root = resolveZxaCodeHome(env);
  const sessionsDir = path.join(root, "sessions");
  try {
    return fs.readdirSync(sessionsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".json"))
      .map((e) => path.join(sessionsDir, e.name))
      .sort();
  } catch {
    return [];
  }
}

async function readZxaCodeSessions(usageFiles, env = process.env) {
  const root = resolveZxaCodeHome(env);
  const files = Array.isArray(usageFiles) && usageFiles.length ? usageFiles : resolveZxaCodeUsageFiles(env);
  if (!files.length) return [];

  const bySession = new Map();
  const seen = new Set();

  for (const filePath of files) {
    let text;
    try {
      text = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const lines = text.split("\n");
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx].trim();
      if (!line) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!entry || entry.app !== "zcode" || typeof entry.sessionId !== "string" || !entry.sessionId) continue;
      if (entry.sessionId === "provider-test") continue;
      const ms = Date.parse(entry.timestamp || "");
      if (!Number.isFinite(ms) || ms < MIN_ZXACODE_TIMESTAMP_MS) continue;

      const dedupKey = `${entry.timestamp}|${entry.sessionId}|${entry.messageId || ""}|${entry.inputTokens}|${entry.outputTokens}|${idx}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const input = toNonNegativeInt(entry.inputTokens);
      const output = toNonNegativeInt(entry.outputTokens);
      const cached = toNonNegativeInt(entry.cacheReadTokens);
      const reasoning = toNonNegativeInt(entry.reasoningTokens);
      const total = input + cached + output;
      if (total === 0 && reasoning === 0) continue;

      let group = bySession.get(entry.sessionId);
      if (!group) {
        group = {
          sessionId: entry.sessionId,
          files: new Set([filePath]),
          times: [],
          messageIds: new Set(),
          modelUsage: new Map(),
          buckets: new Map(),
          tokens: {
            input_tokens: 0,
            cached_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: 0,
          },
        };
        bySession.set(entry.sessionId, group);
      } else {
        group.files.add(filePath);
      }

      group.times.push(ms);
      if (entry.messageId) group.messageIds.add(entry.messageId);

      const model = (typeof entry.model === "string" && entry.model.trim()) ? entry.model.trim() : "zxacode-unknown";
      group.tokens.input_tokens += input;
      group.tokens.cached_input_tokens += cached;
      group.tokens.output_tokens += output;
      group.tokens.reasoning_output_tokens += reasoning;
      group.tokens.total_tokens += total;

      let mRow = group.modelUsage.get(model);
      if (!mRow) {
        mRow = {
          model,
          input_tokens: 0,
          cached_input_tokens: 0,
          cache_creation_input_tokens: 0,
          output_tokens: 0,
          reasoning_output_tokens: 0,
          total_tokens: 0,
          usage_events: 0,
          edit_turns: 0,
        };
        group.modelUsage.set(model, mRow);
      }
      mRow.input_tokens += input;
      mRow.cached_input_tokens += cached;
      mRow.output_tokens += output;
      mRow.reasoning_output_tokens += reasoning;
      mRow.total_tokens += total;
      mRow.usage_events += 1;

      const bucketStart = toUtcHalfHourStart(new Date(ms).toISOString());
      if (bucketStart) {
        const bKey = `${bucketStart}|${model}`;
        let bRow = group.buckets.get(bKey);
        if (!bRow) {
          bRow = {
            hour_start: bucketStart,
            model,
            input_tokens: 0,
            cached_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: 0,
            usage_events: 0,
          };
          group.buckets.set(bKey, bRow);
        }
        bRow.input_tokens += input;
        bRow.cached_input_tokens += cached;
        bRow.output_tokens += output;
        bRow.reasoning_output_tokens += reasoning;
        bRow.total_tokens += total;
        bRow.usage_events += 1;
      }
    }
  }

  const rows = [];
  for (const group of bySession.values()) {
    const meta = readZxaCodeSessionMeta(root, group.sessionId);
    if (meta?.file) group.files.add(meta.file);
    const orderedTimes = [...group.times].sort((a, b) => a - b);
    let activeMs = 0;
    for (let i = 1; i < orderedTimes.length; i += 1) {
      const gap = orderedTimes[i] - orderedTimes[i - 1];
      if (gap <= 30 * 60 * 1000) activeMs += gap;
    }
    const models = [...group.modelUsage.values()];
    const turns = meta?.userTurns || group.messageIds.size || models.reduce((s, r) => s + r.usage_events, 0);
    rows.push({
      identity: group.sessionId,
      files: [...group.files],
      session_id: group.sessionId,
      title: meta?.title || null,
      project_ref: meta?.directory || root,
      model: models.length === 1 ? models[0].model : models.length > 1 ? "mixed" : "zxacode-unknown",
      model_usage: models,
      usage_buckets: [...group.buckets.values()],
      tokens: group.tokens,
      turns,
      edit_turns: meta?.editTurns || 0,
      retry_turns: 0,
      subagent_calls: 0,
      subagent_types: {},
      usage_events: models.reduce((s, r) => s + r.usage_events, 0),
      started_at: orderedTimes.length ? new Date(orderedTimes[0]).toISOString() : null,
      ended_at: orderedTimes.length ? new Date(orderedTimes.at(-1)).toISOString() : null,
      active_ms: activeMs,
      provenance: {
        source: "local-session-log",
        confidence: "observed",
        retry_confidence: "inferred",
        content_retained: false,
        usage: "zxacode-jsonl-ledger",
      },
    });
  }

  return rows;
}

module.exports = {
  resolveZxaCodeHome,
  resolveZxaCodeUsageFiles,
  readZxaCodeSessionMeta,
  zxaCodeSessionDependencies,
  readZxaCodeSessions,
};
