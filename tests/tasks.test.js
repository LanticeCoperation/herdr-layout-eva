import { describe, it, expect } from "vitest";
import { taskSummary, claudeTasks, agyTasks, claudeHelpers, agyHelpers } from "../mods/eva-agents/sync.js";

const line = (o) => JSON.stringify(o);
const task = (id, status, extra = {}) => line({ id: String(id), subject: `task ${id}`, status, blocks: [], blockedBy: [], ...extra });

describe("taskSummary", () => {
  it("算完成數與總數，current 取第一個進行中的 activeForm", () => {
    expect(taskSummary([
      { status: "completed", subject: "a" },
      { status: "in_progress", subject: "b", activeForm: "doing b" },
      { status: "in_progress", subject: "c" },
      { status: "pending", subject: "d" },
    ])).toEqual({ done: 1, total: 4, current: "doing b" });
  });

  it("沒有 activeForm 時用 subject，AGY 用 title；done 也算完成", () => {
    expect(taskSummary([{ status: "in_progress", subject: "only subject" }]).current).toBe("only subject");
    expect(taskSummary([{ status: "done", title: "x" }, { status: "in_progress", title: "y" }])).toEqual({ done: 1, total: 2, current: "y" });
  });

  it("空清單回傳 null", () => {
    expect(taskSummary([])).toBeNull();
    expect(taskSummary(null)).toBeNull();
  });
});

describe("claudeTasks", () => {
  it("依 id 排序、略過壞檔與 deleted", () => {
    const r = claudeTasks([task(10, "pending"), task(2, "completed"), "{broken", task(3, "deleted"), task(9, "in_progress", { activeForm: "nine" })]);
    expect(r).toEqual({ done: 1, total: 3, current: "nine" });
  });

  it("PowerShell 的 {}、null、單一字串都能讀", () => {
    expect(claudeTasks({})).toBeNull();
    expect(claudeTasks(null)).toBeNull();
    expect(claudeTasks(task(1, "pending"))).toEqual({ done: 0, total: 1, current: null });
  });

  it("只剩 .highwatermark 的標記表示清單已完成並被清掉", () => {
    expect(claudeTasks(['{"finished":true}'])).toEqual({ done: 0, total: 0, current: null, finished: true });
  });
});

describe("agyTasks", () => {
  const steps = (index, list) => line({ step_index: index, type: "PLANNER_RESPONSE", tool_calls: [{ name: "update_steps", args: { steps: JSON.stringify(list) } }] });
  const user = (index) => line({ step_index: index, type: "USER_INPUT", content: "hi" });

  it("用最後一次 update_steps（steps 是 JSON 字串）", () => {
    const list = [{ status: "done", title: "a" }, { status: "in_progress", title: "b" }, { status: "pending", title: "c" }];
    expect(agyTasks(steps(40, list), user(37))).toEqual({ done: 1, total: 3, current: "b" });
  });

  it("使用者輸入比清單新時，清單屬於上一個請求：不顯示", () => {
    expect(agyTasks(steps(144, [{ status: "in_progress", title: "left over" }]), user(148))).toBeNull();
  });

  it("沒有 update_steps 或 steps 壞掉時回傳 null", () => {
    expect(agyTasks("", "")).toBeNull();
    expect(agyTasks(line({ step_index: 1, tool_calls: [{ name: "update_steps", args: { steps: "[oops" } }] }), "")).toBeNull();
  });
});

describe("claudeHelpers", () => {
  const meta = (description, finished, age) => ({ meta: line({ description, ...(finished ? { finished: true } : {}) }), age });

  it("沒有 finished 且最近有寫入的才算執行中", () => {
    expect(claudeHelpers([meta("done one", true, 5), meta("running one", false, 5), meta("dead one", false, 7200), meta("no jsonl", false, -1)]))
      .toEqual({ running: 1, total: 4, current: "running one" });
  });

  it("PowerShell 的 {} 與單一物件", () => {
    expect(claudeHelpers({})).toBeNull();
    expect(claudeHelpers(meta("solo", false, 1))).toEqual({ running: 1, total: 1, current: "solo" });
  });
});

describe("agyHelpers", () => {
  const info = (role, state = "SUBAGENT_STATE_ALIVE") => line({ conversationId: "x", subagentDescriptor: { role }, state });

  it("ALIVE 不代表在跑：看自己的對話最後一步", () => {
    expect(agyHelpers([
      { info: info("tool running"), age: 5, last: line({ type: "GENERIC", status: "RUNNING" }) },
      { info: info("replied"), age: 5, last: line({ type: "PLANNER_RESPONSE", status: "DONE" }) },
      { info: info("calling tools"), age: 5, last: line({ type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name: "x" }] }) },
      { info: info("quiet"), age: 5000, last: "" },
      { info: info("killed", "SUBAGENT_STATE_KILLED"), age: 5, last: "" },
    ])).toEqual({ running: 2, total: 5, current: "tool running" });
  });

  it("沒有子 agent 回傳 null", () => {
    expect(agyHelpers({})).toBeNull();
    expect(agyHelpers(null)).toBeNull();
  });
});
