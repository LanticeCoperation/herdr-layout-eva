// The screenshots of the focused Claude Code session, kept in this module: every copy of the
// mod shares it. Only the ids and times of deleted ones go to shared.json; image files live in data/eva-shots/<run>/
// and are deleted on the next start, when the layout goes, or when they drop off the list.
import { exec, hc, home, appHome, shared, setShared, window } from "herdr";
import * as fs from "fs/promises";
import { Buffer } from "buffer";
import { namesOf, offsetsOf, shotsOf, sizeOf, pickSession, trim, hide, isHidden } from "./parse.js";

const KEEP = 40, SESSIONS = 3;
export const FRESH = "eva-shots.fresh"; // new images since the panel was last on screen
const HIDDEN = "eva-shots.hidden"; // what the person deleted

export const store = { sessions: new Map(), current: null, state: "idle", error: null };
export const current = () => store.sessions.get(store.current) ?? null;
export const publish = () => setShared("eva-shots.tick", (Number(shared("eva-shots.tick")) || 0) % 1e6 + 1);

const DATA = () => `${appHome()}/data/eva-shots`;
let run = null;

async function empty(dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory()) await empty(`${dir}/${e.name}`);
    else await fs.unlink(`${dir}/${e.name}`).catch(() => {});
  }
  await fs.rmdir(dir).catch(() => {});
}

export async function start() {
  store.sessions.clear();
  store.current = null;
  await empty(DATA());
  run = Date.now().toString(36);
  await fs.mkdir(`${DATA()}/${run}/raw`, { recursive: true });
}

export async function stop() {
  const dir = run && `${DATA()}/${run}`;
  store.sessions.clear();
  store.current = run = null;
  if (!dir) return;
  // Started now, it goes on after this copy is gone.
  if (window()?.platform === "windows") await exec("cmd", ["/c", "rmdir", "/s", "/q", dir.replace(/\//g, "\\")]);
  else await exec("rm", ["-rf", dir]);
}

const json = async (path) => {
  try { return JSON.parse(await fs.readFile(path, "utf8")); } catch { return null; }
};

/** The Claude Code session in a local terminal: { id, main, title }, or null. */
export async function sessionOf(terminal) {
  const r = await hc(["get", terminal, "--json"]);
  if (r.code !== 0) return null;
  const t = JSON.parse(r.stdout), dir = `${home()}/.claude`;
  const files = (await fs.readdir(`${dir}/sessions`).catch(() => [])).filter((f) => f.endsWith(".json"));
  const all = (await Promise.all(files.map((f) => json(`${dir}/sessions/${f}`)))).filter(Boolean);
  const s = pickSession(all, { pids: [t.foreground?.pid, t.pid].filter(Boolean), title: t.title });
  if (!s?.sessionId || !s.cwd) return null;
  let main = `${dir}/projects/${s.cwd.replace(/[^A-Za-z0-9]/g, "-")}/${s.sessionId}.jsonl`;
  if (!(await fs.exists(main))) {
    main = s.jobId ? (await json(`${dir}/jobs/${s.jobId}/state.json`))?.linkScanPath : null;
    if (!main || !(await fs.exists(main))) return null;
  }
  if (window()?.platform === "windows") main = main.replace(/\//g, "\\");
  return { id: s.sessionId, main, title: s.name ?? t.title ?? "" };
}

function open(found) {
  let s = store.sessions.get(found.id);
  if (!s) s = { id: found.id, offset: 0, subs: new Map(), names: new Map(), ids: new Set(), shots: [], first: true };
  store.sessions.delete(found.id); // the newest last
  store.sessions.set(found.id, Object.assign(s, { main: found.main, title: found.title }));
  for (const [id, old] of store.sessions) {
    if (store.sessions.size <= SESSIONS) break;
    store.sessions.delete(id);
    for (const shot of old.shots) fs.unlink(`${appHome()}/${shot.file}`).catch(() => {});
  }
  return s;
}

function drop(s, gone, what) {
  setShared(HIDDEN, hide(shared(HIDDEN), s.id, what));
  s.shots = s.shots.filter((shot) => !gone.includes(shot));
  for (const shot of gone) fs.unlink(`${appHome()}/${shot.file}`).catch(() => {});
  publish();
}

/** Deletes one image of the shown session: Herdr's copy, never the transcript or the file it was read from. */
export function remove(id) {
  const s = current(), shot = s?.shots.find((x) => x.id === id);
  if (shot) drop(s, [shot], { id });
}

/** Deletes every image a session has so far. New ones still show up. */
export function clear(session) {
  const s = store.sessions.get(session);
  if (s?.shots.length) drop(s, s.shots, { before: Math.max(...s.shots.map((x) => x.at)) });
}

/** Reads what a session added since the last look. Returns how many images are new. */
export async function look(cx, found) {
  const s = open(found), dir = `${DATA()}/${run}`, raw = `${dir}/raw`;
  const windows = window()?.platform === "windows", script = `${appHome()}/mods/eva-shots/scan`;
  const args = [raw, s.main, String(s.offset), s.main.replace(/\.jsonl$/, windows ? "\\subagents" : "/subagents"),
    ...[...s.subs].slice(-16).map(([path, at]) => `${path}=${at}`)];
  const r = windows
    ? await exec("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", `${script}.ps1`, ...args], { timeout: 60000 })
    : await exec("sh", [`${script}.sh`, ...args], { timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || "無法讀取對話紀錄");
  for (const [id, use] of namesOf(r.stdout)) s.names.set(id, use);
  let added = 0;
  // 0-… is the session, the others its sub-agents. One at a time: a line can be megabytes.
  for (const name of (await fs.readdir(raw)).sort().reverse()) {
    const path = `${raw}/${name}`;
    let shots = [];
    try { shots = shotsOf(await fs.readFile(path, "utf8"), s.names); } catch { /* half a line: it comes again */ }
    await fs.unlink(path).catch(() => {});
    for (const { data, ...shot } of shots) {
      if (s.ids.has(shot.id)) continue;
      s.ids.add(shot.id);
      if (isHidden(shared(HIDDEN), s.id, shot)) continue;
      const bytes = Buffer.from(data, "base64"), size = sizeOf(bytes);
      if (!size?.w || !size.h) continue;
      const file = `data/eva-shots/${run}/${s.id.slice(0, 8)}-${s.ids.size}.${shot.type}`;
      await fs.writeFile(`${appHome()}/${file}`, bytes);
      s.shots.push({ ...shot, ...size, file, sub: !name.startsWith("0-") });
      added++;
    }
    await cx.sleep(1);
  }
  for (const [path, at] of offsetsOf(r.stdout)) path === s.main ? (s.offset = at) : s.subs.set(path, at);
  while (s.names.size > 3000) s.names.delete(s.names.keys().next().value);
  const [kept, dropped] = trim(s.shots, KEEP);
  s.shots = kept;
  for (const old of dropped) fs.unlink(`${appHome()}/${old.file}`).catch(() => {});
  const first = s.first;
  s.first = false;
  return first ? 0 : added;
}
