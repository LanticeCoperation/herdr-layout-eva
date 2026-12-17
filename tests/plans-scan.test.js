import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseScan, SCAN_SH } from "../mods/eva-plans/scan.js";

// The script is for macOS and Linux; Windows uses PowerShell.
describe.skipIf(process.platform === "win32")("SCAN_SH", () => {
  let base, home, repo;
  const put = (path, at) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "# x\n");
    if (at) utimesSync(path, at, at);
  };
  const scan = (...folders) =>
    parseScan(execFileSync("sh", ["-c", SCAN_SH, "plans", ...folders], { env: { ...process.env, HOME: home }, encoding: "utf8" }));
  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "plans-")));
    home = join(base, "home");
    repo = join(home, "my repo 'a' $x");
    put(join(repo, "specs/2026-12-16-舊的.md"), 1797000000);
    put(join(repo, "specs/2026-12-17-new one.md"), 1797000100.5);
    put(join(repo, "specs/2026-12-17-附件A.md"));
    put(join(repo, "specs/README.md"));
    put(join(repo, "docs/superpowers/plans/2026-12-15-p.md"), 1796000000);
    put(join(home, "specs/2026-12-17-home.md"));
    put(join(base, "specs/2026-12-17-above.md"));
    mkdirSync(join(repo, "src/app"), { recursive: true });
    mkdirSync(join(home, "bare"), { recursive: true });
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it("finds the project's plans from a folder below it, newest first", () => {
    const r = scan(join(repo, "src/app"));
    expect(r.root).toBe(repo);
    expect(r.dirs).toEqual([join(repo, "specs"), join(repo, "docs/superpowers/plans")]);
    expect(r.files.map((f) => f.path.slice(repo.length + 1))).toEqual(
      ["specs/2026-12-17-new one.md", "specs/2026-12-16-舊的.md", "docs/superpowers/plans/2026-12-15-p.md"]);
    expect(r.files[0].mtime).toBe(1797000100500);
    expect(r.files[0].born).toBeGreaterThan(0);
  });
  it("never takes the home folder's plans or those above it", () => {
    expect(scan(join(home, "bare"))).toBeNull();
    expect(scan(home)).toBeNull();
  });
  it("goes on to the next folder when the first has none", () => {
    expect(scan(join(home, "bare"), repo).root).toBe(repo);
  });
  it("is null for a folder that is gone, / and nothing", () => {
    expect(scan("/nonexistent/a/b")).toBeNull();
    expect(scan("/")).toBeNull();
    expect(scan()).toBeNull();
  });
});

describe("parseScan", () => {
  it("uses the last change when there is no creation time", () => {
    const at = (born) => parseScan(`R /r\nF 100.5 ${born} /r/specs/a b.md\nD /r/specs\n`).files[0];
    for (const born of ["0.000", "-", "?"]) expect(at(born)).toEqual({ path: "/r/specs/a b.md", mtime: 100500, born: 100500 });
    expect(at("99").born).toBe(99000);
  });
  it("keeps the newest up to the limit", () => {
    const r = parseScan("R /r\nF 1 1 /r/a.md\nF 3 3 /r/c.md\nF 2 2 /r/b.md\n", 2);
    expect(r.files.map((f) => f.path)).toEqual(["/r/c.md", "/r/b.md"]);
  });
});
