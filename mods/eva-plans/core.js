// Finding plans on disk and the state the copies share.
import { exec, hc, home, readTextFile, shared, setShared, agents, settings, window } from "herdr";
import { titleOf, tasksOf, baseName, boxesOf, stateLine, trackOf, stepsIn, rowsOf, progressOf, joinPath } from "./parse.js";
import { SCAN_SH, parseScan } from "./scan.js";

export const DATA = "eva-plans.data"; // { root, terminal, plans: [{ path, rel, title, mtime, tasks }], error }
export const RUNS = "eva-plans.runs"; // { "<path>|<task id or *>": started at, ms }
const LIMIT = 40;

export const data = () => shared(DATA) ?? null;
export const runs = () => shared(RUNS) ?? {};
export const runKey = (path, task) => `${path}|${task?.id ?? "*"}`;
export function markRun(path, task) {
  const kept = Object.entries(runs()).sort((a, b) => b[1] - a[1]).slice(0, 199);
  setShared(RUNS, { ...Object.fromEntries(kept), [runKey(path, task)]: Date.now() });
}

// PowerShell reads curly single quotes as quotes too.
const quote = (s) => "'" + s.replace(/['‘’‚‛]/g, "$&$&") + "'";
const norm = (p) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
export const inside = (root, p) => norm(p) === norm(root) || norm(p).startsWith(norm(root) + "\\");

// The folder the agent really works in: Herdr's own cwd is the shell's, and stays
// behind when claude was started from (or moved to) another folder. Only without a program's
// folder does the shell's count: else an agent would be offered another project's plans.
export async function foldersOf(terminal) {
  const r = await hc(["get", terminal, "--json"]);
  if (r.code !== 0) return [];
  const info = JSON.parse(r.stdout);
  return [info.foreground?.cwd || info.cwd].filter(Boolean);
}

// Windows; scan.js does the same elsewhere. From each folder up to its drive (never the home folder or above it), the first one
// with dated plans: specs/, docs/superpowers/{plans,specs}, docs/plans, plans.
const SCAN = `
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$home1 = $HomeDir.TrimEnd('\\')
$subs = 'specs','docs\\superpowers\\plans','docs\\superpowers\\specs','docs\\plans','plans'
foreach ($start in $Starts) {
  $d = [IO.DirectoryInfo]::new($start)
  while ($d -and $d.Parent) {
    if (($home1 + '\\').StartsWith($d.FullName.TrimEnd('\\') + '\\', 'OrdinalIgnoreCase')) { break }
    $dirs = @($subs | ForEach-Object { Join-Path $d.FullName $_ } | Where-Object { [IO.Directory]::Exists($_) })
    $files = @($dirs | ForEach-Object { [IO.DirectoryInfo]::new($_).GetFiles('*.md') } |
      Where-Object { $_.Name -match '^\\d{4}-\\d{2}-\\d{2}-' -and $_.Name -notmatch '附件' } |
      Sort-Object LastWriteTimeUtc -Descending | Select-Object -First ${LIMIT})
    if ($files.Count) {
      @{ root = $d.FullName; dirs = $dirs; files = @($files | ForEach-Object {
        @{ path = $_.FullName; mtime = [DateTimeOffset]::new($_.LastWriteTimeUtc).ToUnixTimeMilliseconds()
        born = [DateTimeOffset]::new($_.CreationTimeUtc).ToUnixTimeMilliseconds() } }) } | ConvertTo-Json -Compress -Depth 4
      exit 0
    }
    $d = $d.Parent
  }
}
'null'
`;

export async function scan(folders) {
  // With WSL active Herdr's terminals, folders and exec are the distribution's.
  if (window()?.platform !== "windows" || settings()?.wsl) {
    const r = await exec("sh", ["-c", SCAN_SH, "plans", ...folders], { timeout: 20000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "無法讀取計劃書資料夾");
    return parseScan(r.stdout, LIMIT);
  }
  const script = `$HomeDir = ${quote(home())}; $Starts = @(${folders.map(quote).join(",")})\n${SCAN}`;
  const r = await exec("powershell", ["-NoProfile", "-Command", script], { timeout: 20000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "無法讀取計劃書資料夾");
  const found = JSON.parse(r.stdout.trim() || "null");
  if (!found) return null;
  const list = (x) => (Array.isArray(x) ? x : x?.path || typeof x === "string" ? [x] : []);
  return { root: found.root, dirs: list(found.dirs), files: list(found.files) };
}

const read = new Map(); // path -> { mtime, title, tasks, boxes, line }
export async function describe(root, files) {
  const out = [];
  for (const f of files) {
    let known = read.get(f.path);
    if (known?.mtime !== f.mtime) {
      const text = await readTextFile(f.path).catch(() => null);
      known = { mtime: f.mtime, title: text ? titleOf(text, f.path) : baseName(f.path), tasks: text ? tasksOf(text) : [], boxes: text ? boxesOf(text) : null, line: text ? stateLine(text) : null };
      if (text) read.set(f.path, known);
    }
    out.push({ path: f.path, rel: f.path.slice(root.replace(/\\$/, "").length + 1), born: f.born, ...known });
  }
  return out;
}

// The project's 執行計畫.md: at its root or in 00-專案管理/.
export const trackerPaths = (root) => {
  const sep = root.includes("\\") ? "\\" : "/", base = root.replace(/[\\/]$/, "");
  return [`${base}${sep}00-專案管理${sep}執行計畫.md`, `${base}${sep}執行計畫.md`];
};
const NAMED_MS = 5 * 60000;
let named = { key: "", at: 0, map: {} }; // other documents' plan -> step ids; they rarely change
// Each plan's progress, read fresh on every scan (the tracker changes without the plans changing).
// Returns the tracker's folder too, so a change there is noticed.
export async function progress(root, plans) {
  let track = null, at = null;
  for (const p of trackerPaths(root)) {
    const text = await readTextFile(p).catch(() => null);
    if (text) { track = trackOf(text); at = p; break; }
  }
  if (track) {
    const dir = at.replace(/[\\/][^\\/]+$/, "");
    const key = `${at}\n${JSON.stringify(track.steps)}\n${track.docs.join("\n")}`;
    if (named.key !== key || Date.now() - named.at > NAMED_MS) {
      const map = {};
      for (const doc of track.docs.slice(0, 120)) {
        const path = joinPath(dir, doc, root);
        const text = path ? await readTextFile(path).catch(() => null) : null;
        if (!text) continue;
        for (const [plan, ids] of Object.entries(stepsIn(text, track.steps)))
          for (const id of ids) if (!(map[plan] ??= []).includes(id)) map[plan].push(id);
      }
      named = { key, at: Date.now(), map };
    }
  }
  const list = plans.map((p) => ({ ...p, progress: progressOf(track ? rowsOf(track, named.map, p.path) : [], p.boxes, p.line) }));
  return { plans: list, dir: at ? at.replace(/[\\/][^\\/]+$/, "") : null };
}

// Local agents at work inside this project right now.
export async function busyIn(root) {
  const out = [];
  for (const a of agents()) {
    if (a.status !== "working" || a.address.includes("/")) continue;
    const where = await foldersOf(a.address).catch(() => []);
    if (where[0] && inside(root, where[0])) out.push(a.title || a.address);
  }
  return out;
}
