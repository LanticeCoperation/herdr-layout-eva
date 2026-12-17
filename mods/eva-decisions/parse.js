// Pure text work on 待決定清單.md (no Herdr imports, so node can test it).

// Where a project keeps the list, in the order they are tried.
export const NAMES = ["00-專案管理/待決定清單.md", "待決定清單.md"];
const DONE = /已決定/, SKIP = /提醒|不用看|移出/;
const LEVELS = { "🔴": 3, "🟠": 2, "🟡": 1, "🟢": 0 };

export const baseName = (p) => p.split(/[\\/]/).pop();
export const plain = (s) => s.replace(/~~.*?~~/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<br\s*\/?>/gi, " ").replace(/[`*]/g, "").replace(/\s+/g, " ").trim();

// ---------------- paths ----------------

const sepOf = (p) => (p.includes("\\") ? "\\" : "/");
export const join = (dir, rel) => dir.replace(/[\\/]+$/, "") + sepOf(dir) + rel.replace(/[\\/]/g, sepOf(dir));
const key = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
export const inside = (dir, p) => key(p) === key(dir) || key(p).startsWith(key(dir) + "/");

/** The folder and those above it, never the home folder, one above it, or a drive's root. */
export function ancestors(folder, home) {
  const out = [];
  let d = folder.replace(/[\\/]+$/, "");
  while (/[\\/]/.test(d) && !inside(d, home)) {
    out.push(d);
    d = d.slice(0, Math.max(d.lastIndexOf("/"), d.lastIndexOf("\\")));
  }
  return out;
}

/** A link in the file at `from` as an absolute path, or null when it isn't a Markdown file. */
export function resolveLink(from, href) {
  let path = href.trim().replace(/^<|>$/g, "").replace(/#.*$/, "");
  if (!path || /^[a-z][a-z0-9+.-]*:|^[\\/]/i.test(path)) return null;
  try { path = decodeURIComponent(path); } catch { /* a literal % in a name */ }
  if (!/\.md$/i.test(path)) return null;
  const parts = from.split(/[\\/]/).slice(0, -1);
  for (const p of path.split(/[\\/]/)) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  return parts.join(sepOf(from));
}

// ---------------- one list ----------------

const cellsOf = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
const linksOf = (s) => [...s.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g)].map((m) => ({ label: plain(m[1]), href: m[2] }));
const blank = (s) => !s || /^[—–-]+$/.test(s);

/**
 * { open: [{ id, title, level, group, line, fields: [{ name, text }], links, source }], decided: [id] }
 * Any table whose header has a # (or G) column counts; the other columns keep their own names,
 * which differ from list to list. A 出處 of「同上」gets the row above's source spelled out.
 */
export function parseList(text) {
  const open = [], decided = [];
  let h2 = "", h3 = "", cols = null, above = null;
  text.split(/\r?\n/).forEach((line, i) => {
    const h = /^(#{2,4})\s+(.+)$/.exec(line);
    if (h) {
      if (h[1].length === 2) { h2 = plain(h[2]); h3 = ""; } else h3 = plain(h[2]);
      cols = null;
      return;
    }
    if (!/^\s*\|/.test(line)) { cols = null; return; }
    const cells = cellsOf(line);
    if (!cols) { cols = cells.map(plain); above = null; return; }
    if (cells.every((c) => /^:?-+:?$/.test(c))) return;
    const at = cols.findIndex((c) => c === "#" || c === "G");
    if (at < 0) return;
    const id = plain(cells[at] ?? "");
    if (DONE.test(h2)) { if (!blank(id)) decided.push(id); return; }
    if (SKIP.test(h2) || SKIP.test(h3)) return;
    const raw = cells[at + 1] ?? "", mark = /^[\s*]*(🔴|🟠|🟡|🟢)/u.exec(raw)?.[1];
    const title = plain(mark ? raw.replace(mark, "") : raw);
    const fields = [], links = linksOf(raw);
    let source = null;
    cols.forEach((name, c) => {
      const cell = cells[c] ?? "";
      let value = plain(cell), own = linksOf(cell);
      if (name === "出處") {
        const same = /^同上\s*/.exec(value);
        if (same && above) {
          const rest = value.slice(same[0].length);
          value = rest ? `${above.name} ${rest}` : above.text;
          own = [...above.links, ...own];
        }
        // The part a later「同上 §7」builds on: the document, without its own section.
        if (!blank(value)) source = value;
        above = { text: value, links: own, name: same && above ? above.name : value.replace(/\s*§.*$/, "") };
      }
      if (c === at || c === at + 1) return;
      if (!blank(value)) fields.push({ name, text: value });
      links.push(...own);
    });
    // A struck-out row (~~41~~) is settled, and「— | —」only fills an empty table.
    if (!title || blank(title) || !id) return;
    open.push({
      id: blank(id) ? null : id, title, level: LEVELS[mark] ?? null, group: h3 || h2, line: i + 1, fields, source,
      links: links.filter((l, n) => links.findIndex((x) => x.href === l.href) === n),
    });
  });
  return { open, decided };
}

// ---------------- the same list on several branches ----------------

/** `git worktree list --porcelain` as [{ path, branch }]. */
export function parseWorktrees(text) {
  return text.split(/\r?\n\r?\n/).filter((b) => !/^(bare|prunable)/m.test(b)).map((b) => ({
    path: /^worktree (.+)$/m.exec(b)?.[1],
    branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] ?? /^HEAD (\w{7})/m.exec(b)?.[1] ?? "?",
  })).filter((w) => w.path);
}

const keyOf = (item) => item.id ?? item.title;
const same = (a, b) => a.title === b.title && JSON.stringify(a.fields) === JSON.stringify(b.fields);

/**
 * versions[0] is the agent's own branch; each is { branch, root, file, text }. Gives
 * { groups: [{ name, items }], count }: items also say where they were read (file, root, branch)
 * and how the branches differ (`only`: not in the agent's own; `note`: decided or changed elsewhere).
 */
export function merge(versions) {
  const lists = versions.map((v) => ({ ...v, ...parseList(v.text) }));
  const [own, ...others] = lists;
  const items = own.open.map((item) => ({ ...item, file: own.file, root: own.root, branch: own.branch, only: false, note: null }));
  const have = new Set(own.open.map(keyOf)), settled = new Set(own.decided);
  for (const item of items) {
    for (const v of others) {
      if (item.id && v.decided.includes(item.id) && !v.open.some((o) => o.id === item.id)) item.note ??= `${v.branch} 已決定`;
      else {
        const twins = v.open.filter((o) => keyOf(o) === keyOf(item) && o.group === item.group);
        if (twins.length && !twins.some((o) => same(o, item))) item.note ??= `${v.branch} 內容不同`;
      }
    }
  }
  for (const v of others) {
    const fresh = v.open.filter((o) => !have.has(keyOf(o)) && !settled.has(o.id));
    for (const item of fresh) {
      have.add(keyOf(item));
      items.push({ ...item, file: v.file, root: v.root, branch: v.branch, only: true, note: null });
    }
  }
  const groups = [];
  for (const item of items) {
    let g = groups.find((x) => x.name === item.group);
    if (!g) groups.push((g = { name: item.group, items: [] }));
    g.items.push(item);
  }
  return { groups, count: new Set(items.map(keyOf)).size };
}

// ---------------- handing one over ----------------

// One line, no quotes, backticks or other shell marks: it travels through a shell's command line.
const safe = (s) => s.replace(/["'`‘’“”$%^&|<>\\;!]/g, " ").replace(/\s+/g, " ").trim();
export const nameOf = (item) => (item.id ? `#${item.id}` : "");

export function promptFor(item) {
  const file = item.file.replace(/\\/g, "/");
  const title = safe(item.title).slice(0, 120);
  const what = item.id ? `${nameOf(item)}（${title}）` : `這一項：${title}`;
  return `請處理待決定清單 ${file} 的 ${what}，只處理這一項。`
    + "先讀清單裡這一列，再依出處找出相關的文件與程式位置（寫同上時看上一列的出處）。"
    + (item.source ? `出處：${safe(item.source).slice(0, 200)}。` : "")
    + "先回報：資料與程式在哪些檔案、現況、建議做法與影響範圍，然後停下來等我決定，在我確認之前不要修改任何檔案。"
    + "我決定之後，先看 git 狀態，不要覆蓋其他人進行中的修改；做完再依清單檔頭的規則把這一列移到已決定並回寫。";
}
