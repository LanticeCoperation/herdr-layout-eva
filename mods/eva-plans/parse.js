// Pure text work on plan files (no Herdr imports, so node can test it).

const plain = (s) => s.replace(/[`*]/g, "").replace(/\s+/g, " ").trim();

export const baseName = (p) => p.split(/[\\/]/).pop();

export function titleOf(text, path) {
  const h1 = /^#\s+(.+)$/m.exec(text);
  return h1 ? plain(h1[1]) : baseName(path).replace(/\.md$/i, "");
}

// The tasks a plan lists:
//   - **T1：title** …        (bullets, also with a [ ] box)
//   | **T1：title** | …      (a table's first cell)
//   ### Task 1: title        (superpowers plans)
// With a「任務清單」section only that section counts: T1 is also mentioned elsewhere.
export function tasksOf(text) {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^##\s.*任務清單/.test(l));
  let part = lines;
  if (at >= 0) {
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((l) => /^##?\s/.test(l));
    part = end < 0 ? rest : rest.slice(0, end);
  }
  const out = [], seen = new Set();
  for (const line of part) {
    const m =
      /^(?:[-*]\s+(?:\[[ xX]\]\s+)?|\|\s*)\*\*(T\d+[a-z]?(?:\s*[～~-]\s*T\d+[a-z]?)?)\s*[：:]\s*(.+?)\*\*/.exec(line) ??
      /^#{2,4}\s+(Task\s+\d+)\s*[：:]\s*(.+)$/.exec(line);
    if (!m || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ id: m[1], title: plain(m[2]) });
  }
  return out;
}

// How far a plan got, from the project's 執行計畫.md. A step row is
//   | W-7 | ✅ 2026-12-01 **完成** — what it did ([spec](../specs/2026-12-01-x.md)) … |
// with an id, then a cell starting with a mark (an old one struck out, ~~⏸ …~~, comes first).
// It belongs to the first dated plan it links: later links are only context. Rows whose
// first cell is a date (decision logs) or without a mark don't count.
const MARKS = { "✅": "done", "🔄": "doing", "🧪": "check", "🟡": "part", "⏳": "todo", "⏸": "hold", "❌": "drop" };
export const STATE_LABEL = { done: "完成", doing: "進行中", test: "待實測", check: "待驗證", part: "部分", todo: "未開始", hold: "暫緩", drop: "取消" };
const STEP_ROW = /^\|\s*([A-Za-z0-9][A-Za-z0-9.-]*)\s*\|\s*(?:~~[^~]*~~\s*)*(✅|🔄|🧪|🟡|⏳|⏸️?|❌)([^|]*)(.*)$/u;
const LINK = /\]\(([^)\s]+)\)/g;
const isPlan = (file) => /^\d{4}-\d{2}-\d{2}-.+\.md$/i.test(file);
const target = (t) => {
  let file = t.split("#")[0];
  try { file = decodeURI(file); } catch { /* keep it as written */ }
  return file;
};
// The first dated plan a piece of text links, by file name in lower case.
function firstPlan(text) {
  for (const [, t] of text.matchAll(LINK)) {
    const file = baseName(target(t));
    if (isPlan(file)) return file.toLowerCase();
  }
  return null;
}

/** { steps: { id: state }, plans: { plan: [ids] }, docs: [other .md files it links, as written] } */
export function trackOf(text) {
  const steps = {}, plans = {}, docs = new Set();
  for (const line of text.split(/\r?\n/)) {
    for (const [, t] of line.matchAll(LINK)) {
      const file = target(t);
      if (/\.md$/i.test(file) && !isPlan(baseName(file)) && !/^[a-z]+:/i.test(file)) docs.add(file);
    }
    const m = STEP_ROW.exec(line);
    if (!m || /^\d{4}-\d{2}-\d{2}$/.test(m[1])) continue;
    let state = MARKS[m[2].replace("\uFE0F", "")];
    if (state === "doing" && /待(使用者)?實測/.test(m[3])) state = "test";
    if (state === "todo" && /暫緩|暫停/.test(m[3])) state = "hold";
    steps[m[1]] = state;
    const plan = firstPlan(m[3] + m[4]);
    if (plan) (plans[plan] ??= []).push(m[1]);
  }
  return { steps, plans, docs: [...docs] };
}

// Another document's table that names the steps of each plan, like a design document's
//   | P2 後端 | … | 1-28、W-28 | [P2 spec](../specs/2026-12-12-p2.md)：已實作 |
// A cell of only known step ids, then a later cell linking a dated plan.
export function stepsIn(text, steps) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    for (let i = 0; i < cells.length; i++) {
      const ids = cells[i].replace(/[`*]/g, "").split(/\s*[、,，/]\s*|\s+/).filter(Boolean);
      if (!ids.length || !ids.every((id) => id in steps)) continue;
      const plan = firstPlan(cells.slice(i + 1).join("|"));
      if (plan) for (const id of ids) if (!(out[plan] ??= []).includes(id)) out[plan].push(id);
      break;
    }
  }
  return out;
}

// A plan's step rows: those that link it first, else those another document names for it.
export function rowsOf(track, named, file) {
  const plan = baseName(file).toLowerCase();
  const ids = track?.plans[plan] ?? named?.[plan] ?? [];
  return ids.map((id) => ({ id, state: track.steps[id] }));
}

// `rel` (a link, / separated) from folder `dir`, in dir's own separator; null if it climbs out of `root`.
export function joinPath(dir, rel, root) {
  const sep = dir.includes("\\") ? "\\" : "/";
  const parts = dir.split(/[\\/]+/);
  for (const part of rel.split(/[\\/]+/)) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  const path = parts.join(sep);
  const norm = (p) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
  return norm(path).startsWith(norm(root) + "/") ? path : null;
}

// The plan's own state line, under its title (before the first ## section):
//   > 狀態：✅ 完成（2026-12-21）      > 狀態：🔄 待實測      狀態：已完成（2026-12-15 驗收）
// Only a value that starts with a mark or a state word counts: plans also carry lines like
// "狀態：使用者已同意升級" or "Status: Approved" that say nothing about progress.
const WORDS = [
  [/^(待使用者實測|待實測)/, "test"], [/^(已完成|完成|已實作|已結案|結案)/, "done"], [/^進行中/, "doing"],
  [/^待驗證/, "check"], [/^部分/, "part"], [/^(未開始|待開始)/, "todo"], [/^(暫緩|暫停)/, "hold"], [/^(取消|不做)/, "drop"],
];
export function stateLine(text) {
  for (const line of text.split(/\r?\n/)) {
    if (/^##\s/.test(line)) break;
    const m = /^\s*(?:>\s*)?(?:[-*]\s+)?\**狀態\**\s*[：:]\s*(.+)$/.exec(line);
    if (!m) continue;
    const value = m[1].replace(/[`*]/g, "").trim();
    const mark = /^(?:~~[^~]*~~\s*)*(✅|🔄|🧪|🟡|⏳|⏸️?|❌)\s*(.*)$/u.exec(value);
    const rest = mark ? mark[2] : value;
    let state = mark ? MARKS[mark[1].replace("\uFE0F", "")] : WORDS.find(([re]) => re.test(rest))?.[1];
    if (!state) continue;
    // The same reading as a tracker row's.
    if (state === "doing" && /待(使用者)?實測/.test(rest)) state = "test";
    if (state === "todo" && /暫緩|暫停/.test(rest)) state = "hold";
    const date = /(\d{4})-(\d{2})-(\d{2})/.exec(rest);
    return { state, date: date ? `${Number(date[2])}/${Number(date[3])}` : null };
  }
  return null;
}

// A plan's own check boxes: { done, total }, or null without any or with none ticked: most
// plans are carried out without ticking them (superpowers keeps its own to-do list), so
// "0 of 236" would only say nobody ticked.
export function boxesOf(text) {
  let done = 0, total = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*[-*]\s+\[([ xX])\]/.exec(line);
    if (!m) continue;
    total++;
    if (m[1] !== " ") done++;
  }
  return done ? { done, total } : null;
}

// One plan's progress: its own state line, else its tracker rows, else its boxes. `finished` only when every row
// that owns it is done or cancelled (or every box is ticked); null when nothing says.
export function progressOf(rows, boxes, line = null) {
  if (line) return { line, finished: line.state === "done" || line.state === "drop" };
  if (rows?.length) return { rows, finished: rows.every((r) => r.state === "done" || r.state === "drop") };
  if (boxes) return { boxes, finished: boxes.done === boxes.total };
  return null;
}

// One line, no quotes or backticks: it travels through a shell's command line.
export function promptFor(rel, task) {
  const file = rel.replace(/\\/g, "/");
  const guard = "開始前先看 git 狀態，若有其他人進行中的修改，不要覆蓋，先告訴我。文件寫明要由我確認或決定的事，停下來問我。";
  // The plan's state line is what the PLANS panel reads: the agent keeps it current.
  const state = "計劃書標題下方的狀態行（引言行「狀態：…」，沒有就在標題下一行新增）：開始時改成「狀態：🔄 進行中」；全部做完並驗證後改成「狀態：✅ 完成（今天日期）」；做完但要等我實測時改成「狀態：🔄 待實測」；只做了部分就維持「狀態：🔄 進行中」。";
  if (task)
    return `請執行計劃書 ${file} 的任務 ${task.id}（${task.title}），只做這一項。先讀完整份計劃書；相依的任務若還沒完成，先告訴我。${guard}${state}完成後依計劃書的驗收條件驗證並回報。`;
  return `請執行計劃書 ${file}。先讀完整份計劃書，確認哪些任務已經完成，再依任務清單的順序做剩下的任務。${guard}${state}每完成一項就依驗收條件驗證並回報。`;
}

export function when(ms, now = Date.now()) {
  const d = new Date(ms), n = new Date(now);
  const two = (x) => String(x).padStart(2, "0");
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.toDateString() === n.toDateString()) return `今天 ${time}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}
