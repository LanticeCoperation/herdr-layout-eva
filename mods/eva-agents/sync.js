// Context: the percent of an agent's context window still free (the card shows 100 minus it), read from
// its own session files every 15 s. Local Claude Code, Codex and OpenCode; any
// other agent (or one it can't read) has no rate (null).
// Adapted from FunnyQ/herdr-layout-p5's sp-context.js.
//
// Reads: ~/.claude/sessions/<pid>.json, the session's jsonl (its last few MB,
// plus a compaction count over bytes appended since the last poll), ~/.claude/settings.json; for Codex, ~/.codex/state_*.sqlite and its
// rollout file; for OpenCode, ~/.local/share/opencode/opencode.db (read-only)
// and ~/.cache/opencode/models.json. Runs pgrep, ps, lsof, sqlite3, grep, jq,
// and `claude --version` (every 10 min) to flag Claude Code sessions older than
// the installed CLI.
// Nothing leaves the machine.
//
// Windows: one PowerShell run of win.ps1 per poll does the same reads (Claude Code, Codex and
// Antigravity; Codex via its rollout files, no sqlite3; Antigravity via
// ~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl;
// OpenCode isn't read) and hands back the raw lines,
// which the parsers below turn into a rate. Windows pids, so a fish.exe that nests more fish.exe
// still leads to its agent.
//
// Task lists (Windows only): Claude Code's ~/.claude/tasks/<session id>/*.json (TaskCreate /
// TaskUpdate) and Antigravity's last update_steps call, as { done, total, current } (taskStats).

import { terminals, exec, home, readTextFile, window, appHome } from "herdr";

const POLL = 15000;
// A PowerShell run costs 1-2 s.
const WINDOWS_POLL = 20000;
const WINDOWS_READERS = new Set(["claude", "codex", "antigravity", "agy"]);
// Antigravity (agy) reports as "antigravity"; win.ps1 knows it by that one key.
const AGY_KEYS = new Set(["antigravity", "agy"]);
const isWindows = () => window()?.platform === "windows";
const CLAUDE_WINDOW = 1000000;
// Antigravity keeps the window only in its protobuf conversation db (512000 for every model seen,
// gemini-4-neon-high and gemini-4-hydrogen-tiered-high, 2026-12-11); its transcript has none.
const AGY_WINDOW = 512000;
const rates = new Map();
const stats = new Map();
const versions = new Map();
const tasks = new Map();
const helpers = new Map();

const rows = (text) =>
  text.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

const left = (used, window) =>
  Math.max(0, Math.min(100, 100 - (used / window) * 100));

export function claudeRate(text, settings) {
  const last = rows(text)
    .filter(
      (r) =>
        r.type === "assistant" &&
        r.message?.usage &&
        r.message.model !== "<synthetic>" &&
        !r.isSidechain,
    )
    .at(-1);
  if (!last) return null;
  const { model, usage } = last.message;
  const used =
    usage.input_tokens +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0);
  // autoCompactWindow can be "auto" or null: only a positive number overrides.
  const window =
    [
      settings?.modelSettings?.[model]?.autoCompactWindow,
      settings?.autoCompactWindow,
    ].find((w) => typeof w === "number" && w > 0) ?? CLAUDE_WINDOW;
  const rate = left(used, window);
  return Number.isFinite(rate) ? rate : null;
}

export function codexRate(text) {
  const info = rows(text)
    .filter((r) => r.payload?.type === "token_count" && r.payload.info)
    .at(-1)?.payload.info;
  if (!info) return null;
  return left(info.last_token_usage.input_tokens, info.model_context_window);
}

// Antigravity's transcript.jsonl: one PLANNER_RESPONSE line per model call. input_tokens is only the
// uncached part; cache_read_tokens is the rest (it equals the previous call's total).
export function agyRate(text, window = AGY_WINDOW) {
  const last = rows(text)
    .filter(
      (r) =>
        r.type === "PLANNER_RESPONSE" &&
        r.source === "MODEL" &&
        typeof r.input_tokens === "number",
    )
    .at(-1);
  if (!last) return null;
  const rate = left(last.input_tokens + (last.cache_read_tokens ?? 0), window);
  return Number.isFinite(rate) ? rate : null;
}

// A task list -> { done, total, current }: current is the first task in progress (its activeForm
// when it has one), null when none is. Statuses: Claude pending / in_progress / completed,
// Antigravity pending / in_progress / done.
export function taskSummary(list) {
  if (!list?.length) return null;
  const doneish = (s) => s === "completed" || s === "done";
  const active = list.find((t) => t.status === "in_progress");
  return {
    done: list.filter((t) => doneish(t.status)).length,
    total: list.length,
    current: active ? (active.activeForm || active.subject || active.title || "").trim() || null : null,
  };
}

// Claude Code: the raw texts of ~/.claude/tasks/<session id>/<id>.json, in id order.
// PowerShell turns no files into {} or null and one file into a bare string, never [].
export function claudeTasks(texts) {
  const all = Array.isArray(texts) ? texts : typeof texts === "string" ? [texts] : [];
  // win.ps1's mark for a folder whose finished list Claude Code already cleared: done, count unknown.
  if (all.length === 1 && /^\{"finished":true\}$/.test(all[0])) return { done: 0, total: 0, current: null, finished: true };
  const list = all.flatMap((text) => {
    try {
      const t = JSON.parse(text);
      return t && t.id != null && t.status !== "deleted" ? [t] : [];
    } catch {
      return [];
    }
  });
  list.sort((a, b) => Number(a.id) - Number(b.id) || String(a.id).localeCompare(String(b.id)));
  return taskSummary(list);
}

// Antigravity: the last line holding an update_steps call, whose `steps` argument is itself JSON
// text. A step left in progress when a request ended stays so, so a list older than the last user
// input belongs to an earlier request: none then, until the agent writes a new one.
export function agyTasks(stepsText, userText) {
  const line = rows(stepsText ?? "").filter((r) => r.tool_calls?.some((c) => c.name === "update_steps")).at(-1);
  if (!line) return null;
  const user = rows(userText ?? "").filter((r) => r.type === "USER_INPUT").at(-1);
  if (user && user.step_index > line.step_index) return null;
  const call = line.tool_calls.filter((c) => c.name === "update_steps").at(-1);
  try {
    const steps = typeof call.args?.steps === "string" ? JSON.parse(call.args.steps) : call.args?.steps;
    return Array.isArray(steps) ? taskSummary(steps.filter((s) => s && typeof s === "object")) : null;
  } catch {
    return null;
  }
}

// Sub-agents -> { running, total, current }: current is the first running one's description.
// PowerShell hands back {} for none and a bare object for one.
const items = (x) => (Array.isArray(x) ? x : x && typeof x === "object" && Object.keys(x).length ? [x] : []);
const helperSummary = (list) => {
  if (!list.length) return null;
  const running = list.filter((h) => h.running);
  return { running: running.length, total: list.length, current: running[0]?.name || null };
};

// Claude Code: meta.json gains "finished":true when the sub-agent ends. One never finished whose own
// transcript went quiet for 30 minutes died with its session, so it doesn't count as running.
const CLAUDE_QUIET = 1800;
export function claudeHelpers(raw) {
  return helperSummary(items(raw).flatMap((i) => {
    try {
      const m = JSON.parse(i.meta);
      return [{ name: m.description || m.agentType || "", running: m.finished !== true && i.age >= 0 && i.age < CLAUDE_QUIET }];
    } catch {
      return [];
    }
  }));
}

// Antigravity: state stays ALIVE after the work, so a sub-agent is at work when its conversation was
// written in the last 15 minutes and its last step isn't a finished reply (a model response, DONE,
// with no tool calls). win.ps1 sends that last line only for recent ones.
const AGY_QUIET = 900;
export function agyHelpers(raw) {
  return helperSummary(items(raw).flatMap((i) => {
    try {
      const s = JSON.parse(i.info);
      let last = null;
      try { last = i.last ? JSON.parse(i.last) : null; } catch {}
      const replied = last?.type === "PLANNER_RESPONSE" && last.status === "DONE" && !last.tool_calls?.length;
      const running = s.state !== "SUBAGENT_STATE_KILLED" && i.age >= 0 && i.age < AGY_QUIET && !replied;
      return [{ name: s.subagentDescriptor?.role || s.subagentDescriptor?.typeName || "", running }];
    } catch {
      return [];
    }
  }));
}

export function opencodeRate(tokens, window) {
  if (!tokens || !window) return null;
  const used =
    (tokens.input ?? 0) +
    (tokens.cache?.read ?? 0) +
    (tokens.cache?.write ?? 0);
  return left(used, window);
}

// Each compaction writes one system line; tool output that merely mentions the
// subtype is escaped inside a string, and a line cut by a scan window doesn't parse.
export const countCompacts = (text) =>
  rows(text).filter(
    (r) => r.type === "system" && r.subtype === "compact_boundary",
  ).length;

export function formatSize(bytes) {
  const k = bytes / 1024;
  if (k < 1000) return `${Math.round(k)}K`;
  if (k < 1024 * 1000) return `${Math.round(k / 1024)}M`;
  return `${(k / 1024 / 1024).toFixed(1)}G`;
}

export const claudeVersion = (text) =>
  text.match(/\d+\.\d+\.\d+/)?.[0] ?? null;

// Numeric per segment; an unknown side is never older.
export function isOlder(running, installed) {
  if (!running || !installed) return false;
  const a = running.split(".").map(Number);
  const b = installed.split(".").map(Number);
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] < b[i];
}

// macOS `ps -o etime`: [[dd-]hh:]mm:ss.
export function elapsedMs(etime) {
  const [days, clock] = etime.trim().includes("-")
    ? etime.trim().split("-")
    : ["0", etime.trim()];
  const parts = clock.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  const [h, m, sec] = parts;
  return (((Number(days) * 24 + h) * 60 + m) * 60 + sec) * 1000;
}

const sh = async (command, args, options) =>
  (await exec(command, args, options)).stdout.trim();
// Transcripts reach gigabytes: grep only their last few MB, wider only when that
// window holds nothing usable (a huge tool result or image after the last turn).
const WINDOWS = [4e6, 64e6, 0];
async function lastMatching(file, needle, parse) {
  for (const bytes of WINDOWS) {
    const source = bytes
      ? `tail -c ${bytes} "$2" | grep -F -- "$1"`
      : 'grep -F -- "$1" "$2"';
    const value = parse(
      await sh("sh", [
        "-c",
        `${source} | tail -n 20`,
        "sh",
        needle,
        file,
      ]),
    );
    if (value != null) return value;
  }
  return null;
}

// Compactions and transcript size, scanning only the bytes appended since the last
// poll. The file only grows; a smaller size means a new file, so scan it whole.
// The whole-file scan is a plain grep (BSD `head -c` is ~5x slower) with exec's
// longest timeout: a 4.6 GB transcript takes about 40 s. If even that fails, the
// file shows no count rather than rescanning every poll.
const COMPACT = '"subtype":"compact_boundary"';
const FIRST_SCAN = 600000;
const scans = new Map();
export async function transcript(file) {
  const size = Number(await sh("stat", ["-f", "%z", file]));
  if (!size) return null;
  const seen = scans.get(file);
  if (seen?.compacts === null) return { compacts: null, bytes: size };
  if (seen?.size === size) return { compacts: seen.compacts, bytes: size };
  const from = seen && size > seen.size ? seen.size : 0;
  try {
    const text = from
      ? await sh("sh", [
          "-c",
          'tail -c +"$1" "$2" | head -c "$3" | grep -F -- "$4" || true',
          "sh",
          String(from + 1),
          file,
          String(size - from),
          COMPACT,
        ])
      : await sh("sh", ["-c", 'grep -F -- "$1" "$2" || true', "sh", COMPACT, file], {
          timeout: FIRST_SCAN,
        });
    const compacts = (from ? seen.compacts : 0) + countCompacts(text);
    scans.set(file, { size, compacts });
    return { compacts, bytes: size };
  } catch {
    if (from) return { compacts: seen.compacts, bytes: size };
    scans.set(file, { size, compacts: null });
    return { compacts: null, bytes: size };
  }
}

// Herdr starts agents inside an interactive shell (sometimes a login shell
// around it), so the agent can be a few levels below the terminal's pid.
const children = async (pid) =>
  (await sh("pgrep", ["-P", String(pid)])).split("\n").filter(Boolean);
async function descendants(pid, depth = 4) {
  const kids = await children(pid);
  if (depth <= 1) return kids;
  return [
    ...kids,
    ...(await Promise.all(kids.map((k) => descendants(k, depth - 1)))).flat(),
  ];
}

async function claude(pid, address) {
  const session = JSON.parse(
    (await readTextFile(`${home()}/.claude/sessions/${pid}.json`)) ?? "null",
  );
  if (!session) return null;
  session.version ? versions.set(address, session.version) : versions.delete(address);
  const folder = session.cwd.replace(/[^A-Za-z0-9]/g, "-");
  const file = `${home()}/.claude/projects/${folder}/${session.sessionId}.jsonl`;
  const settings = JSON.parse(
    (await readTextFile(`${home()}/.claude/settings.json`)) ?? "{}",
  );
  const counts = await transcript(file).catch(() => null);
  counts ? stats.set(address, counts) : stats.delete(address);
  return lastMatching(file, '"usage"', (text) => claudeRate(text, settings));
}

// Codex sessions are written by a shared app-server, not the codex process: find the
// thread by its resume id, else the newest interactive thread in the agent's folder.
async function codex(pid) {
  const argv = await sh("ps", ["-o", "command=", "-p", pid]);
  if (!/\bcodex\b/.test(argv)) return null; // a shell between the terminal and codex
  const id = argv.match(/\bresume\s+([0-9a-f-]{36})\b/)?.[1];
  const cwd = id
    ? null
    : (await sh("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"]))
        .split("\n")
        .find((l) => l.startsWith("n"))
        ?.slice(1);
  if (!id && !cwd) return null;
  const where = id
    ? `id = '${id}'`
    : `cwd = '${cwd.replaceAll("'", "''")}' and source in ('cli', 'vscode')`;
  const file = await sh("sh", [
    "-c",
    'sqlite3 "$(ls "$HOME"/.codex/state_*.sqlite | tail -n 1)" "$1"',
    "sh",
    `select rollout_path from threads where ${where} order by updated_at_ms desc limit 1`,
  ]);
  if (!file) return null;
  return lastMatching(file, '"token_count"', codexRate);
}

// OpenCode keeps everything in one sqlite file. The agent's session is the newest
// top-level one in its folder touched since the process started (a fresh start
// has none until the first message). The window comes from its models cache.
// v1 writes `session` + `message`; v2 writes `session_v2` + `session_message`.
const OPENCODE_QUERIES = {
  v2: (
    dir,
    since,
  ) => `select json_extract(m.data, '$.model.providerID') as provider, json_extract(m.data, '$.model.id') as model,
      json_extract(m.data, '$.tokens') as tokens, m.time_created as at
    from session_message m join session_v2 s on s.id = m.session_id
    where s.directory = ${dir} and s.parent_id is null and s.time_updated >= ${since}
      and m.type = 'assistant' and json_extract(m.data, '$.tokens.input') is not null
    order by m.time_created desc limit 1`,
  v1: (
    dir,
    since,
  ) => `select json_extract(m.data, '$.providerID') as provider, json_extract(m.data, '$.modelID') as model,
      json_extract(m.data, '$.tokens') as tokens, m.time_created as at
    from message m join session s on s.id = m.session_id
    where s.directory = ${dir} and s.parent_id is null and s.time_updated >= ${since}
      and json_extract(m.data, '$.role') = 'assistant' and json_extract(m.data, '$.tokens.input') is not null
    order by m.time_created desc limit 1`,
};

// Model context windows: the models cache file, then the catalog OpenCode keeps
// in its db (kv, a models-dev:v<N>:catalog key) now that the cache file no
// longer exists. The catalog row is ~12 MB, so a found window is remembered per
// model; a miss (db locked, catalog not written yet) is retried on the next poll.
// The path goes inside a single-quoted SQL literal, hence the doubled quotes.
const sqlQuote = (s) => s.replaceAll("'", "''");
export const catalogPath = (provider, model) =>
  `$."${sqlQuote(provider)}".models."${sqlQuote(model)}".limit.context`;

// OpenCode numbers the key (v2, v3, ...) and drops rows cached under older
// names, so read whichever is there. The key is a glob, so name a single row:
// the highest version, in case two are cached. A :meta sibling never matches.
export const catalogQuery = (provider, model) =>
  `select json_extract(json_extract(value, '$.body'), '${catalogPath(provider, model)}')
    from kv where key glob 'models-dev:v*:catalog' order by key desc limit 1`;

export const rememberFound = (lookup) => {
  const found = new Map();
  return async (...args) => {
    const key = args.join("/");
    if (found.has(key)) return found.get(key);
    const value = await lookup(...args);
    if (value) found.set(key, value);
    return value;
  };
};

const opencodeWindow = rememberFound(
  async (provider, model) =>
    Number(
      await sh("jq", [
        "-r",
        "--arg",
        "p",
        provider,
        "--arg",
        "m",
        model,
        ".[$p].models[$m].limit.context // empty",
        `${home()}/.cache/opencode/models.json`,
      ]).catch(() => ""),
    ) ||
    Number(
      await sh("sqlite3", [
        "-readonly",
        `${home()}/.local/share/opencode/opencode.db`,
        catalogQuery(provider, model),
      ]).catch(() => ""),
    ) ||
    null,
);

async function opencode(pid) {
  const argv = await sh("ps", ["-o", "command=", "-p", pid]);
  if (!/\bopencode\b/.test(argv) || /\bserve\b/.test(argv)) return null;
  const cwd = (await sh("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"]))
    .split("\n")
    .find((l) => l.startsWith("n"))
    ?.slice(1);
  if (!cwd) return null;
  const started = Math.floor(
    Date.now() - elapsedMs(await sh("ps", ["-o", "etime=", "-p", pid])),
  );
  const dir = `'${cwd.replaceAll("'", "''")}'`;
  const db = `${home()}/.local/share/opencode/opencode.db`;
  // Each query alone: a missing table (older or newer OpenCode) only empties its own result.
  const found = await Promise.all(
    Object.values(OPENCODE_QUERIES).map(async (query) => {
      const out = await sh("sqlite3", [
        "-readonly",
        "-json",
        db,
        query(dir, started),
      ]);
      try {
        return out ? JSON.parse(out)[0] : null;
      } catch {
        return null;
      }
    }),
  );
  const row = found.filter(Boolean).sort((a, b) => b.at - a.at)[0];
  if (!row) return null;
  return opencodeRate(JSON.parse(row.tokens), await opencodeWindow(row.provider, row.model));
}

// A login shell, so PATH finds claude however it was installed. On Windows claude is usually a
// .cmd shim, which only cmd can start.
const INSTALLED_EVERY = 600000;
let installed = { version: null, at: -Infinity };
async function installedClaude() {
  if (Date.now() - installed.at < INSTALLED_EVERY) return;
  installed.at = Date.now();
  installed.version = claudeVersion(
    await (isWindows() ? sh("cmd", ["/c", "claude", "--version"]) : sh("sh", ["-lc", "claude --version"])).catch(() => ""),
  );
}

const READERS = { claude, codex, opencode };

/** The agent's sync rate (0–100), or null when unknown. */
export const syncRate = (address) => rates.get(address) ?? null;

/** A Claude Code agent's compaction count and transcript bytes, or null. */
export const transcriptStats = (address) => stats.get(address) ?? null;

/** The agent's task list as { done, total, current } (Claude Code and Antigravity on Windows), or null. */
export const taskStats = (address) => tasks.get(address) ?? null;

/** The agent's sub-agents as { running, total, current } (Claude Code and Antigravity on Windows), or null. */
export const helperStats = (address) => helpers.get(address) ?? null;

/** A Claude Code agent's version, and whether the installed CLI is newer; or null. */
export function agentVersion(address) {
  const version = versions.get(address);
  return version
    ? { version, stale: isOlder(version, installed.version) }
    : null;
}

// What win.ps1 returned for one agent -> its rate, and for Claude Code its transcript stats.
// `from` is where the PowerShell scan started counting compactions and `compacts` the lines it
// found. No lines (null) with `from` past 0 means nothing was appended since the last poll, so
// the count stands; with `from` at 0 the file was too big to scan, so there is no count.
export function windowsReading(r, seen) {
  if (r.kind === "codex") return { rate: codexRate(r.usage ?? ""), counts: null };
  if (r.kind === "antigravity") return { rate: agyRate(r.usage ?? ""), counts: null };
  let compacts;
  if (seen?.compacts === null) compacts = null; // too big once: no count
  else if (r.compacts == null) compacts = r.from ? seen.compacts : null;
  else compacts = (r.from ? seen.compacts : 0) + countCompacts(r.compacts);
  return {
    rate: claudeRate(r.usage ?? "", JSON.parse(r.settings || "{}")),
    counts: { compacts, bytes: r.size },
  };
}

// Herdr 0.1.21's terminals() has no pid; herdr-core's own record has it, the program in front
// and the title the agent set (Claude Code's daemon sessions are found by that title).
// Through exec, not hc(): hc() has no timeout, and one `hc get` that never answered (around a
// /exit and resume) stalled the poll loop for good, freezing every card's reading.
const CORE_TIMEOUT = 10000;
async function coreInfo(address) {
  try {
    const r = await exec("hc", ["get", address, "--json"], { timeout: CORE_TIMEOUT });
    return r.code === 0 ? JSON.parse(r.stdout) : null;
  } catch {
    return null;
  }
}

async function pollWindows(live) {
  const infos = await Promise.all(live.map((t) => coreInfo(t.address)));
  const args = [
    ...live.map((t, i) => {
      const info = infos[i] ?? {};
      const pid = t.pid ?? info.pid ?? "";
      const cwd = t.foreground?.cwd ?? info.foreground?.cwd ?? t.cwd ?? info.cwd ?? "";
      const title = encodeURIComponent(info.title ?? t.title ?? "");
      const key = AGY_KEYS.has(t.program.key) ? "antigravity" : t.program.key;
      return `T|${t.address}|${pid}|${key}|${cwd}|${title}`;
    }),
    ...[...scans].map(([file, v]) => `S|${file}|${v.size}`),
  ];
  const r = await exec(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", `${appHome()}/mods/eva-agents/win.ps1`, ...args],
    { timeout: 120000 }, // the first scan of a big transcript can take a while
  );
  if (r.code !== 0) throw new Error(r.stderr || "win.ps1 failed");
  const found = JSON.parse(r.stdout.trim() || "{}");
  const active = new Set();
  for (const t of live) {
    const raw = found[t.address];
    if (!raw) {
      rates.delete(t.address);
      stats.delete(t.address);
      versions.delete(t.address);
      tasks.delete(t.address);
      helpers.delete(t.address);
      continue;
    }
    let crew = null;
    try {
      crew = raw.kind === "antigravity" ? agyHelpers(raw.helpers) : raw.kind === "claude" ? claudeHelpers(raw.helpers) : null;
    } catch {}
    crew ? helpers.set(t.address, crew) : helpers.delete(t.address);
    raw.version ? versions.set(t.address, raw.version) : versions.delete(t.address);
    // Claude Code deletes a list's files the moment its last task completes (a poll rarely sees
    // n/n): a list of the same transcript that vanished shows as all done until a new one starts.
    // Antigravity's list goes with the next request.
    // Only for the same session: after /clear the old list is gone for good.
    // A task list that fails to read must never cost the agent its context rate.
    let list = null;
    try {
      list = raw.kind === "antigravity" ? agyTasks(raw.steps, raw.user) : raw.kind === "claude" ? claudeTasks(raw.tasks) : null;
    } catch {}
    if (list) list.file = raw.file;
    const before = tasks.get(t.address);
    // Seen while it ran, the count stays (n/n); else the cleared folder's mark says only "done".
    if ((!list || list.finished) && raw.kind === "claude" && before?.file === raw.file && before.total > 0)
      list = { done: before.total, total: before.total, current: null, file: raw.file };
    list ? tasks.set(t.address, list) : tasks.delete(t.address);
    const { rate, counts } = windowsReading(raw, scans.get(raw.file));
    rate == null ? rates.delete(t.address) : rates.set(t.address, rate);
    if (counts) {
      active.add(raw.file);
      scans.set(raw.file, { size: counts.bytes, compacts: counts.compacts });
      stats.set(t.address, counts);
    } else stats.delete(t.address);
  }
  // Only live agents' transcripts go back to win.ps1 as S| arguments: a command line holds about
  // 32K characters, and the map would otherwise keep every transcript ever seen.
  for (const file of scans.keys()) if (!active.has(file)) scans.delete(file);
}

async function poll() {
  const onWindows = isWindows();
  const reads = (key) => (onWindows ? WINDOWS_READERS.has(key) : Boolean(READERS[key]));
  const live = terminals().filter(
    (t) => reads(t.program?.key) && !t.address.includes("/"),
  );
  if (live.some((t) => t.program.key === "claude")) await installedClaude();
  // One failed run (PowerShell busy, a file mid-write) keeps the last readings.
  if (onWindows && live.length) await pollWindows(live).catch(() => {});
  for (const t of onWindows ? [] : live) {
    try {
      let value = null;
      for (const pid of await descendants(t.pid)) {
        value = await READERS[t.program.key](pid, t.address).catch(() => null);
        if (value != null) break;
      }
      value == null ? rates.delete(t.address) : rates.set(t.address, value);
    } catch {
      rates.delete(t.address);
    }
  }
  const alive = new Set(live.map((t) => t.address));
  for (const map of [rates, stats, versions, tasks, helpers])
    for (const address of map.keys())
      if (!alive.has(address)) map.delete(address);
}

export function startSync(cx) {
  cx.spawn(async (cx) => {
    for (;;) {
      await poll();
      cx.notify();
      await cx.sleep(isWindows() ? WINDOWS_POLL : POLL);
    }
  });
}
