// Finding the list of the focused terminal's project, on every branch checked out here.
// Copies share `store`; only a tick, the count and the folded groups go to shared.json.
import { exec, hc, home, readTextFile, shared, setShared, agents, knownAgents } from "herdr";
import { NAMES, ancestors, inside, join, merge, parseWorktrees } from "./parse.js";

const BRANCHES = 12; // worktrees looked at, the agent's own included
export const COUNT = "eva-decisions.count";
const FOLDED = "eva-decisions.folded", RUNS = "eva-decisions.runs";

export const store = { data: null }; // { root, file, branch, branches, groups, count, error }
let last = "";
export function publish(next) {
  const text = JSON.stringify(next);
  if (text === last && store.data) return;
  last = text;
  store.data = next;
  setShared("eva-decisions.tick", (Number(shared("eva-decisions.tick")) || 0) % 1e6 + 1);
  if (shared(COUNT) !== next.count) setShared(COUNT, next.count);
}

const keep = (name, all, size) => setShared(name, Object.fromEntries(Object.entries(all).slice(-size)));
export const folded = (root, group) => Boolean((shared(FOLDED) ?? {})[`${root}|${group}`]);
export function fold(root, group) {
  const { [`${root}|${group}`]: was, ...rest } = shared(FOLDED) ?? {};
  keep(FOLDED, was ? rest : { ...rest, [`${root}|${group}`]: true }, 100);
}
const runKey = (item) => `${item.file}|${item.id ?? item.title}`;
export const ran = (item) => (shared(RUNS) ?? {})[runKey(item)];
export function markRun(item, agent) {
  const { [runKey(item)]: _old, ...rest } = shared(RUNS) ?? {};
  keep(RUNS, { ...rest, [runKey(item)]: { at: Date.now(), agent } }, 200);
}

// The folder the agent really works in; Herdr's own cwd is the shell's.
export async function folderOf(terminal) {
  const r = await hc(["get", terminal, "--json"]);
  if (r.code !== 0) return null;
  const info = JSON.parse(r.stdout);
  return info.foreground?.cwd || info.cwd || null;
}

const listIn = async (dir) => {
  for (const name of NAMES) {
    const file = join(dir, name), text = await readTextFile(file).catch(() => null);
    if (text) return { file, text };
  }
  return null;
};

/** The merged list for a folder, or null when no folder above it keeps one. */
export async function load(folder) {
  let own = null, root = null;
  for (const dir of ancestors(folder, home())) {
    own = await listIn(dir);
    if (own) { root = dir; break; }
  }
  if (!own) return null;
  const versions = [{ branch: "", root, ...own }];
  const r = await exec("git", ["-C", root, "worktree", "list", "--porcelain"], { timeout: 10000 }).catch(() => null);
  if (r?.code === 0) {
    // git writes / on Windows too.
    const trees = parseWorktrees(r.stdout).map((w) => (root.includes("\\") ? { ...w, path: w.path.replace(/\//g, "\\") } : w));
    // Worktrees can lie inside the main one: the longest path that holds root is its own.
    const mine = trees.filter((w) => inside(w.path, root)).sort((a, b) => b.path.length - a.path.length)[0];
    if (mine) {
      versions[0].branch = mine.branch;
      const below = root.slice(mine.path.length).replace(/^[\\/]+/, "");
      for (const w of trees.filter((x) => x !== mine).slice(0, BRANCHES - 1)) {
        const at = below ? join(w.path, below) : w.path, other = await listIn(at);
        if (other) versions.push({ branch: w.branch, root: at, ...other });
      }
    }
  }
  return { root, file: own.file, branch: versions[0].branch, branches: versions.length, ...merge(versions), error: null };
}

/** Local agents at work inside any of these folders right now, by title. */
export async function busyIn(roots) {
  const out = [];
  for (const a of agents()) {
    if (a.status !== "working" || a.address.includes("/")) continue;
    const where = await folderOf(a.address).catch(() => null);
    if (where && roots.some((root) => inside(root, where))) out.push(a.title || a.address);
  }
  return out;
}

// agy takes a first message only after -i; given bare, as Herdr's `task` does, it stops with an error.
export const AGENTS = [
  { id: "claude", name: "Claude", start: (prompt) => ({ argv: ["claude"], task: prompt }) },
  { id: "agy", name: "AGY", start: (prompt) => ({ argv: ["agy", "-i", prompt] }) },
];
export async function installed() {
  const known = await knownAgents().catch(() => null);
  if (!known) return AGENTS.map((a) => a.id);
  return AGENTS.filter((a) => { const k = known.find((x) => x.run?.[0] === a.id); return !k || k.installed; }).map((a) => a.id);
}
