import { describe, expect, it } from "vitest";
import { promptFor, tasksOf, titleOf, when } from "../mods/eva-plans/parse.js";

describe("tasksOf", () => {
  it("reads bullets from the 任務清單 section only", () => {
    const text = "# P\n\n- **T9：not here**\n\n## 8. 任務清單\n\n- **T1：後端 `query`**。AC-1\n  - **T7：nested**\n- [ ] **T2: front**\n\n## 9. 其他\n\n- **T3：not here**\n";
    expect(tasksOf(text)).toEqual([{ id: "T1", title: "後端 query" }, { id: "T2", title: "front" }]);
  });
  it("reads the first cell of a table", () => {
    const text = "## 任務清單\r\n\r\n| 任務 | AC |\r\n|---|---|\r\n| **T1：API** | AC-1 |\r\n";
    expect(tasksOf(text)).toEqual([{ id: "T1", title: "API" }]);
  });
  it("keeps a range as one task", () => {
    expect(tasksOf("- **T3～T8：各群對照**（T3 …）").map((t) => t.id)).toEqual(["T3～T8"]);
  });
  it("reads superpowers plans", () => {
    expect(tasksOf("### Task 1: 設定\n\n- [ ] step\n\n### Task 2: 電文\n").map((t) => t.id)).toEqual(["Task 1", "Task 2"]);
  });
  it("is empty without tasks", () => expect(tasksOf("# P\n\ntext")).toEqual([]));
});

describe("titleOf", () => {
  it("takes the first heading, else the file name", () => {
    expect(titleOf("\n# 急診 `P1`\n", "x.md")).toBe("急診 P1");
    expect(titleOf("no heading", "C:\\a\\2026-12-16-x.md")).toBe("2026-12-16-x");
  });
});

describe("promptFor", () => {
  it("is one line without quotes, with forward slashes", () => {
    for (const task of [null, { id: "T1", title: "後端" }]) {
      const s = promptFor("specs\\2026-12-16-x.md", task);
      expect(s).toContain("specs/2026-12-16-x.md");
      expect(s).not.toMatch(/["'`\n<>|&$]/);
      expect(s).toContain("狀態：✅ 完成");
    }
  });
  it("names the one task", () => expect(promptFor("a.md", { id: "T1", title: "後端" })).toContain("任務 T1（後端）"));
});

describe("when", () => {
  const now = new Date(2026, 11, 17, 8, 0).getTime();
  it("says today, else the date", () => {
    expect(when(new Date(2026, 11, 17, 7, 5).getTime(), now)).toBe("今天 07:05");
    expect(when(new Date(2026, 11, 16, 17, 16).getTime(), now)).toBe("12/16 17:16");
  });
});
