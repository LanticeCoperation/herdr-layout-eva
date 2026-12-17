import { describe, expect, it } from "vitest";
import { ancestors, join, merge, parseList, parseWorktrees, promptFor, resolveLink } from "../mods/eva-decisions/parse.js";

const LIST = `# 待決定清單

## 一、等使用者決定

### 1.1 可以直接決定

| # | 事項 | 現況 | 建議 | 出處 |
|:-:|---|---|---|---|
| 1 | 🔴 **API 沒有限流** | \`a \\| b\` | 加上 | [規格](../specs/a%20b.md#x) §3 |
| 2 | 🟡 按鈕顏色 | 藍 | 綠 | 同上 §7 |
| 3 | 圖示 | — | 換 | 同上 |
| ~~4~~ | ~~舊的~~ ✅ 移到 §四 | — | — | — |

### 1.2 要先問人

| # | 事項 | 缺什麼 | 要問誰 |
|:-:|---|---|---|
| 5 | 網址 | 正式環境 | 維運 |
| — | 沒有編號的 | 日期 | 作者 |
| — | — | — | — |

## 三、提醒

| # | 事項 |
|---|---|
| 9 | 不是決定 |

## 四、已決定

| 日期 | # | 事項 | 決定 |
|---|:-:|---|---|
| 2026-01-02 | 6 | 字型 | 用預設 |
`;

describe("parseList", () => {
  const { open, decided } = parseList(LIST);
  it("keeps what is open, in order, under its heading", () => {
    expect(open.map((o) => [o.id, o.group])).toEqual([
      ["1", "1.1 可以直接決定"], ["2", "1.1 可以直接決定"], ["3", "1.1 可以直接決定"], ["5", "1.2 要先問人"], [null, "1.2 要先問人"]]);
    expect(decided).toEqual(["6"]);
  });
  it("reads the level, the title, the line and each column by its own name", () => {
    expect(open[0]).toMatchObject({ title: "API 沒有限流", level: 3, line: 9 });
    expect(open[0].fields[0]).toEqual({ name: "現況", text: "a | b" });
    expect(open[2].level).toBeNull();
    expect(open[3].fields.map((f) => f.name)).toEqual(["缺什麼", "要問誰"]);
  });
  it("spells out 同上, also after another 同上", () => {
    expect(open.slice(0, 3).map((o) => o.source)).toEqual(["規格 §3", "規格 §7", "規格 §7"]);
    for (const o of open.slice(0, 3)) expect(o.links).toEqual([{ label: "規格", href: "../specs/a%20b.md#x" }]);
  });
  it("is empty without tables, and reads CRLF", () => {
    expect(parseList("# x\n\ntext")).toEqual({ open: [], decided: [] });
    expect(parseList(LIST.replace(/\n/g, "\r\n")).open).toEqual(open);
  });
});

describe("merge", () => {
  const row = (id, title, now = "x") => `| ${id} | ${title} | ${now} |`;
  const text = (open, done = []) => `## 一\n\n### 1.1\n\n| # | 事項 | 現況 |\n|---|---|---|\n${open.join("\n")}\n\n## 四、已決定\n\n| 日期 | # |\n|---|---|\n${done.map((d) => `| d | ${d} |`).join("\n")}\n`;
  const v = (branch, ...a) => ({ branch, root: `/r/${branch}`, file: `/r/${branch}/待決定清單.md`, text: text(...a) });
  const items = (...vs) => merge(vs).groups.flatMap((g) => g.items);
  it("adds what only another branch has, in the same group, with its own file", () => {
    const m = merge([v("main", [row(1, "a")]), v("feat", [row(1, "a"), row(2, "b")])]);
    expect(m.groups).toHaveLength(1);
    expect(m.groups[0].items.map((i) => [i.id, i.only, i.branch])).toEqual([["1", false, "main"], ["2", true, "feat"]]);
    expect(m.groups[0].items[1].file).toBe("/r/feat/待決定清單.md");
    expect(m.count).toBe(2);
  });
  it("says when another branch decided or changed one", () => {
    expect(items(v("main", [row(1, "a"), row(2, "b")]), v("feat", [row(2, "b", "y")], [1])).map((i) => i.note)).toEqual(["feat 已決定", "feat 內容不同"]);
  });
  it("doesn't bring back what the agent's own branch decided", () => {
    expect(items(v("feat", [row(2, "b")], [1]), v("main", [row(1, "a"), row(2, "b")])).map((i) => i.id)).toEqual(["2"]);
  });
  it("counts a number shown in two places once", () => {
    const m = merge([v("main", [row(1, "a"), row(1, "a, the other half")])]);
    expect([m.groups[0].items.length, m.count]).toEqual([2, 1]);
  });
});

describe("paths", () => {
  it("goes up to the drive, never the home folder or above", () => {
    expect(ancestors("D:\\a\\b\\", "C:\\Users\\me")).toEqual(["D:\\a\\b", "D:\\a"]);
    expect(ancestors("c:\\users\\me\\x", "C:\\Users\\me")).toEqual(["c:\\users\\me\\x"]);
    expect(ancestors("/home/me", "/home/me")).toEqual([]);
    expect(ancestors("/srv/a", "/home/me")).toEqual(["/srv/a", "/srv"]);
  });
  it("joins with the folder's own separator", () => {
    expect(join("D:\\a", "00-專案管理/待決定清單.md")).toBe("D:\\a\\00-專案管理\\待決定清單.md");
    expect(join("/a/", "b/c.md")).toBe("/a/b/c.md");
  });
  it("resolves links to Markdown files only", () => {
    expect(resolveLink("D:\\a\\m\\l.md", "../specs/a%20b.md#x")).toBe("D:\\a\\specs\\a b.md");
    expect(resolveLink("/a/l.md", "./b.md")).toBe("/a/b.md");
    for (const href of ["https://x.y/a.md", "#x", "a.png", "C:/a.md", "/etc/a.md"]) expect(resolveLink("/a/l.md", href)).toBeNull();
  });
  it("reads git's worktrees, detached ones by commit, without bare and prunable ones", () => {
    expect(parseWorktrees("worktree D:/r\nHEAD 1234567890\nbranch refs/heads/main\n\nworktree D:/r/w\nHEAD abcdef0123\ndetached\n\nworktree D:/gone\nHEAD 11\nbranch refs/heads/x\nprunable gone\n\nworktree D:/b\nbare\n\n"))
      .toEqual([{ path: "D:/r", branch: "main" }, { path: "D:/r/w", branch: "abcdef0" }]);
  });
});

describe("promptFor", () => {
  it("is one line without shell marks, naming the file, the number and the source", () => {
    const s = promptFor({ id: "2", title: "a \"b\" `c` $d | e", file: "D:\\r\\待決定清單.md", source: "規格 §7" });
    expect(s).toContain("D:/r/待決定清單.md 的 #2（a b c d e）");
    expect(s).toContain("出處：規格 §7。");
    expect(s).not.toMatch(/["'`$|\n\\]/);
  });
  it("uses the title when there is no number", () => expect(promptFor({ id: null, title: "網址", file: "/l.md", source: null })).toContain("這一項：網址"));
});
