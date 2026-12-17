import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fit, hide, isHidden, kindOf, namesOf, offsetsOf, pickSession, shortUrl, shotsOf, sizeOf, trim } from "../mods/eva-shots/parse.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAC0lEQVR4nGNgwAkAABsAAVJnbd0AAAAASUVORK5CYII=";
const use = (id, name, input = {}) => JSON.stringify({ parentUuid: "p", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const text = (t) => ({ type: "text", text: t });
const img = { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } };
const result = (id, content, at = "2026-12-17T00:00:00.000Z") =>
  JSON.stringify({ parentUuid: "p", message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content }] }, timestamp: at });
const TAB = text('\n\nTab Context:\n- Executed on tabId: 7\n- Available tabs:\n  ‧ tabId 5: "b" ("http://h/b")\n  ‧ tabId 7: "訂單" ("http://localhost:5000/#/orders?x=1")');
const CHROME = "mcp__claude-in-chrome__computer";

describe("shotsOf", () => {
  const names = new Map([["a", { name: CHROME }], ["b", { name: "mcp__claude-in-chrome__browser_batch" }], ["r", { name: "Read", file: "C:\\x\\圖 1.png" }]]);
  it("names a browser shot after its tab", () => {
    const [s] = shotsOf(result("a", [text("ok"), img, TAB]), names);
    expect(s).toMatchObject({ id: "a#0", kind: "web", tool: "computer", caption: "#/orders?x=1", type: "png" });
  });
  it("names each shot of a batch after the page it was on", () => {
    const line = result("b", [text("[navigate] Navigated to http://h/#/one"), img, text("[navigate] navigated to http://h/two\n\n"), img, TAB]);
    expect(shotsOf(line, names).map((s) => [s.id, s.caption])).toEqual([["b#0", "#/one"], ["b#1", "/two"]]);
  });
  it("names a file after itself, and lives with an unknown tool", () => {
    expect(shotsOf(result("r", [img]), names)[0]).toMatchObject({ kind: "file", caption: "圖 1.png" });
    expect(shotsOf(result("zz", [img]), names)[0]).toMatchObject({ kind: "tool", tool: "", caption: "" });
  });
  it("skips pasted images and text results, and throws on half a line", () => {
    expect(shotsOf(JSON.stringify({ message: { content: [img, { type: "tool_result", tool_use_id: "a", content: "x" }] } }), names)).toEqual([]);
    expect(() => shotsOf(result("a", [img]).slice(0, -9), names)).toThrow();
  });
});

describe("small parts", () => {
  it("kindOf", () => expect(["mcp__claude-in-chrome__computer", "mcp__Claude_Browser__computer", "mcp__playwright__x", "Read", "Bash", undefined].map(kindOf)).toEqual(["web", "web", "web", "file", "tool", "tool"]));
  it("shortUrl", () => expect(["http://h:1/#/a", "https://h.tw/", "https://h/x?y", "about:blank"].map(shortUrl)).toEqual(["#/a", "h.tw", "/x?y", "about:blank"]));
  it("sizeOf", () => {
    expect(sizeOf(Buffer.from(PNG, "base64"))).toEqual({ w: 2, h: 3 });
    expect(sizeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 1, 2, 3, 4, 3, 1, 0]))).toEqual({ w: 772, h: 258 });
    expect(sizeOf(Buffer.from("not an image at all"))).toBeNull();
  });
  it("pickSession: the pid first, then the only one of that name", () => {
    const s = [{ pid: 1, name: "a" }, { pid: 2, name: "b" }, { pid: 3, name: "b" }];
    expect(pickSession(s, { pids: [9, 2], title: "a" })).toBe(s[1]);
    expect(pickSession(s, { pids: [9], title: "a" })).toBe(s[0]);
    expect(pickSession(s, { pids: [9], title: "b" })).toBeNull();
    expect(pickSession(s, { pids: [], title: "" })).toBeNull();
  });
  it("trim keeps browser shots when files flood in", () => {
    const shots = [{ kind: "web", at: 1 }, ...Array.from({ length: 5 }, (_, i) => ({ kind: "file", at: 10 + i }))];
    const [kept, dropped] = trim(shots, 2);
    expect(kept.map((s) => s.at)).toEqual([14, 13, 1]);
    expect(dropped).toHaveLength(3);
  });
  it("fit", () => {
    expect(fit({ w: 200, h: 100 }, 100, 100)).toEqual({ w: 100, h: 50 });
    expect(fit({ w: 10, h: 10 }, 100, 100)).toEqual({ w: 10, h: 10 });
    expect(fit({ w: 10, h: 10 }, 100, 100, 2)).toEqual({ w: 20, h: 20 });
  });
});

describe("deleted shots", () => {
  const shot = (id, at) => ({ id, at });
  it("hides one shot of one session", () => {
    const list = hide(undefined, "s1", { id: "a#0" });
    expect(isHidden(list, "s1", shot("a#0", 5))).toBe(true);
    expect(isHidden(list, "s1", shot("a#1", 5))).toBe(false);
    expect(isHidden(list, "s2", shot("a#0", 5))).toBe(false);
  });
  it("keeps earlier deletes when another is added", () => {
    const list = hide(hide([], "s1", { id: "a" }), "s1", { id: "b" });
    expect(["a", "b"].map((id) => isHidden(list, "s1", shot(id, 5)))).toEqual([true, true]);
  });
  it("clearing hides everything up to then, not what comes later", () => {
    const list = hide(hide([], "s1", { id: "a" }), "s1", { before: 10 });
    expect([9, 10, 11].map((at) => isHidden(list, "s1", shot(`x${at}`, at)))).toEqual([true, true, false]);
    expect(list).toEqual([{ session: "s1", before: 10, ids: [] }]);
  });
  it("a delete after clearing keeps the clearing", () => {
    const list = hide(hide([], "s1", { before: 10 }), "s1", { id: "new" });
    expect(isHidden(list, "s1", shot("old", 3))).toBe(true);
    expect(isHidden(list, "s1", shot("new", 20))).toBe(true);
  });
  it("forgets the sessions untouched the longest, and does not change its input", () => {
    let list = [];
    for (let i = 0; i < 50; i++) list = hide(list, `s${i}`, { id: "a" });
    const before = JSON.stringify(list), next = hide(list, "s0", { id: "a" });
    expect(list.map((e) => e.session)).toEqual(Array.from({ length: 50 }, (_, i) => `s${i}`));
    expect(hide(next, "s50", { id: "a" }).map((e) => e.session)).toEqual([...Array.from({ length: 48 }, (_, i) => `s${i + 2}`), "s0", "s50"]);
    expect(JSON.stringify(list)).toBe(before);
  });
  it("lives with a broken saved value", () => {
    expect(isHidden("x", "s1", shot("a", 1))).toBe(false);
    expect(isHidden(hide({ x: 1 }, "s1", { id: "a" }), "s1", shot("a", 1))).toBe(true);
  });
});

// scan.ps1 on Windows, scan.sh elsewhere: the same checks.
describe("scan", () => {
  let dir, out, main, subs;
  const win = process.platform === "win32", script = new URL("../mods/eva-shots/scan", import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, "");
  const scan = (from = 0, ...known) => {
    const args = [out, main, String(from), subs, ...known];
    const stdout = win
      ? execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", `${script}.ps1`, ...args], { encoding: "utf8" })
      : execFileSync("sh", [`${script}.sh`, ...args], { encoding: "utf8" });
    const names = new Map(namesOf(stdout)), shots = [];
    for (const f of readdirSync(out).sort()) {
      const line = readFileSync(join(out, f), "utf8");
      if (line.trim()) shots.push(...shotsOf(line, names).map((s) => `${f.split("-")[0] === "0" ? "main" : "sub"}:${s.id}:${s.caption}`));
      rmSync(join(out, f));
    }
    return { shots, offsets: new Map(offsetsOf(stdout)) };
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "shots 'a' "));
    out = join(dir, "out"); main = join(dir, "s.jsonl"); subs = join(dir, "s", "subagents");
    mkdirSync(out); mkdirSync(subs, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("finds images, then only what was added", () => {
    const blob = `{"type":"api-request-blob","message":${JSON.stringify({ content: [{ type: "tool_result", tool_use_id: "a", content: [img] }] })}}`;
    writeFileSync(main, [use("a", CHROME), result("a", [img, TAB]), blob, use("r", "Read", { file_path: `C:\\圖\\"q".png` }), result("r", [img]), ""].join("\n"));
    const first = scan();
    expect(first.shots).toEqual(["main:a#0:#/orders?x=1", 'main:r#0:"q".png']);
    const at = first.offsets.get(main);
    expect(at).toBe(readFileSync(main).length);
    expect(scan(at).shots).toEqual([]);
    appendFileSync(main, `${use("c", CHROME)}\n${result("c", [img, TAB])}\n`);
    expect(scan(at).shots).toEqual(["main:c#0:#/orders?x=1"]);
  });
  it("waits for a line still being written", () => {
    writeFileSync(main, `${use("a", CHROME)}\n${result("a", [img, TAB]).slice(0, 80)}`);
    expect(scan()).toEqual({ shots: [], offsets: new Map() });
  });
  it("starts over when the file got shorter", () => {
    writeFileSync(main, `${use("a", CHROME)}\n${result("a", [img, TAB])}\n`);
    expect(scan(1e9).shots).toHaveLength(1);
  });
  it("keeps browser shots however many files were read after them", () => {
    const files = Array.from({ length: 30 }, (_, i) => `${use(`f${i}`, "Read", { file_path: `/x/${i}.png` })}\n${result(`f${i}`, [img])}`);
    writeFileSync(main, `${use("a", CHROME)}\n${result("a", [img, TAB])}\n${files.join("\n")}\n`);
    const { shots } = scan();
    expect(shots).toHaveLength(21);
    expect(shots[0]).toContain("main:a#0");
    expect(shots.at(-1)).toContain("29.png");
  });
  it("reads sub-agents too, and goes on where it was", () => {
    writeFileSync(main, `${use("m", "Bash")}\n`);
    const sub = subs + sep + "agent-1.jsonl";
    writeFileSync(sub, `${use("a", CHROME)}\n${result("a", [img, TAB])}\n`);
    const r = scan();
    expect(r.shots).toEqual(["sub:a#0:#/orders?x=1"]);
    const at = r.offsets.get(sub);
    appendFileSync(sub, `${use("b", CHROME)}\n${result("b", [img, TAB])}\n`);
    expect(scan(r.offsets.get(main), `${sub}=${at}`).shots).toEqual(["sub:b#0:#/orders?x=1"]);
  });
});
