import { describe, expect, it } from "vitest";
import { boxesOf, joinPath, progressOf, rowsOf, stateLine, stepsIn, trackOf } from "../mods/eva-plans/parse.js";

// A made-up 執行計畫.md: decision log rows (dated), step rows, a struck-out old state.
const TRACKER = [
  "| 日期 | 題目 | 結論 |",
  "|---|---|---|",
  "| 2026-01-05 | 要不要做匯出？ | 要（[spec](../specs/2026-01-05-export.md)） |",
  "",
  "| 項 | 內容 | 相關 |",
  "|:---:|---|---|",
  "| W-1 | ✅ 2026-01-06 **完成** — 匯出 CSV（[spec](../specs/2026-01-05-export.md)） | — |",
  "| W-2 | 🔄 **程式完成、待使用者實測** — 匯入（[spec](../specs/2026-01-07-import.md)；沿用 [匯出](../specs/2026-01-05-export.md)） | — |",
  "| W-3 | ~~⏸ 暫停~~ 🔄 **進行中** — 列印（[spec](../specs/2026-01-08-print.md#t2)） | — |",
  "| W-4 | ⏳ 2026-01-09 **暫緩** — 同步（[spec](../specs/2026-01-09-sync.md)） | — |",
  "| W-5 | 🧪 原型 — 報表 | 見[設計](../02-設計/階段.md) |",
  "| 1-1 | ✅ 後端基底 | — |",
  "| 1-2 | 🟡 後端第二批 | — |",
].join("\n");

describe("trackOf", () => {
  const t = trackOf(TRACKER);
  it("reads each step row's state, a struck-out old one skipped", () => {
    expect(t.steps).toEqual({ "W-1": "done", "W-2": "test", "W-3": "doing", "W-4": "hold", "W-5": "check", "1-1": "done", "1-2": "part" });
  });
  it("gives a row to the first plan it links only; decision rows don't count", () => {
    expect(t.plans).toEqual({
      "2026-01-05-export.md": ["W-1"], "2026-01-07-import.md": ["W-2"],
      "2026-01-08-print.md": ["W-3"], "2026-01-09-sync.md": ["W-4"],
    });
  });
  it("lists the other documents it links", () => {
    expect(t.docs).toEqual(["../02-設計/階段.md"]);
  });
});

describe("stepsIn", () => {
  const t = trackOf(TRACKER);
  it("maps a plan to the step ids a design table names for it", () => {
    const doc = [
      "| 階段 | 內容 | 步驟 | spec |",
      "|---|---|---|---|",
      "| P1 | 基底 | 1-1 | [P1](../specs/2026-01-02-p1.md)：已實作 |",
      "| P2 | 第二批 | 1-2、W-5 | [P2](../specs/2026-01-03-p2.md) |",
      "| P3 | 未知步驟 | 9-9 | [P3](../specs/2026-01-04-p3.md) |",
    ].join("\n");
    expect(stepsIn(doc, t.steps)).toEqual({ "2026-01-02-p1.md": ["1-1"], "2026-01-03-p2.md": ["1-2", "W-5"] });
  });
});

describe("rowsOf and progressOf", () => {
  const t = trackOf(TRACKER);
  const named = { "2026-01-03-p2.md": ["1-2", "W-5"], "2026-01-05-export.md": ["1-2"] };
  it("prefers the rows that link the plan, then the named steps", () => {
    expect(rowsOf(t, named, "D:\\x\\specs\\2026-01-05-export.md")).toEqual([{ id: "W-1", state: "done" }]);
    expect(rowsOf(t, named, "/x/specs/2026-01-03-P2.md")).toEqual([{ id: "1-2", state: "part" }, { id: "W-5", state: "check" }]);
    expect(rowsOf(t, named, "/x/specs/2026-01-01-none.md")).toEqual([]);
  });
  it("is finished only when every row is done", () => {
    expect(progressOf([{ id: "a", state: "done" }, { id: "b", state: "done" }], null).finished).toBe(true);
    expect(progressOf([{ id: "a", state: "done" }, { id: "b", state: "test" }], null).finished).toBe(false);
    expect(progressOf([{ id: "a", state: "done" }, { id: "b", state: "drop" }], null).finished).toBe(true);
    expect(progressOf([], { done: 2, total: 2 })).toEqual({ boxes: { done: 2, total: 2 }, finished: true });
    expect(progressOf([], null)).toBe(null);
  });
});

describe("boxesOf", () => {
  it("counts ticked boxes", () => {
    expect(boxesOf("- [x] a\n  - [ ] b\n* [X] c\n- [ ] d")).toEqual({ done: 2, total: 4 });
  });
  it("says nothing when none is ticked or there are none", () => {
    expect(boxesOf("- [ ] a\n- [ ] b")).toBe(null);
    expect(boxesOf("no boxes")).toBe(null);
  });
});

describe("joinPath", () => {
  it("follows a link from the tracker's folder, in the folder's separator", () => {
    expect(joinPath("D:\\p\\00-專案管理", "../02-設計/階段.md", "D:\\p")).toBe("D:\\p\\02-設計\\階段.md");
    expect(joinPath("/home/a/p/00", "./x.md", "/home/a/p")).toBe("/home/a/p/00/x.md");
  });
  it("refuses a link out of the project", () => {
    expect(joinPath("D:\\p\\00", "../../other/x.md", "D:\\p")).toBe(null);
  });
});

describe("stateLine", () => {
  const plan = (line) => `# 匯出\n\n${line}\n\n## 1. 目標\n\n> 狀態：✅ 完成`;
  it("reads the state line under the title", () => {
    expect(stateLine(plan("> 狀態：✅ 完成（2026-01-06）"))).toEqual({ state: "done", date: "1/6" });
    expect(stateLine(plan("> 狀態：🔄 **程式完成、待使用者實測**"))).toEqual({ state: "test", date: null });
    expect(stateLine(plan("> 狀態：~~⏸ 暫停~~ 🔄 進行中"))).toEqual({ state: "doing", date: null });
    expect(stateLine(plan("- 狀態：已實作（2026-01-02）"))).toEqual({ state: "done", date: "1/2" });
    expect(stateLine(plan("狀態：⏳ 暫緩"))).toEqual({ state: "hold", date: null });
  });
  it("ignores lines that say nothing about progress, and lines past the first section", () => {
    expect(stateLine(plan("> 狀態：使用者已同意範圍（2026-01-05）"))).toBe(null);
    expect(stateLine(plan("**Status:** Approved"))).toBe(null);
    expect(stateLine("# 匯出\n\n## 1. 目標\n\n> 狀態：✅ 完成")).toBe(null);
  });
  it("wins over tracker rows and boxes", () => {
    const line = { state: "test", date: null };
    expect(progressOf([{ id: "W-1", state: "done" }], { done: 1, total: 1 }, line)).toEqual({ line, finished: false });
    expect(progressOf([], null, { state: "drop", date: null }).finished).toBe(true);
  });
});
