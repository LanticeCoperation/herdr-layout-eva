import { describe, it, expect, vi } from "vitest";
import {
  parseBattery,
  parseMemory,
  parseCpu,
  parseNet,
  parseThermal,
  netRate,
  formatBytes,
  snapshot,
  countdown,
  parseCharge,
  cpuLoad,
  winBattery,
  winMemory,
  winThermal,
  snapshotWindows,
  startMachine,
  machine,
  SEP,
  powerSource,
} from "../mods/eva-chrome/machine.js";

const herdr = vi.hoisted(() => ({}));
vi.mock("herdr", () => ({
  exec: (...args) => herdr.exec(...args),
  window: () => herdr.window(),
  appHome: () => "/app",
}));

describe("parseBattery", () => {
  it("插電時是外部電源", () => {
    const text =
      "Now drawing from 'AC Power'\n -InternalBattery-0 (id=23986275)\t70%; AC attached; not charging present: true";
    expect(parseBattery(text)).toEqual({
      percent: 70,
      external: true,
      remaining: null,
    });
  });

  it("放電時是內部電源並帶剩餘分鐘", () => {
    const text =
      "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=23986275)\t82%; discharging; 3:12 remaining present: true";
    expect(parseBattery(text)).toEqual({
      percent: 82,
      external: false,
      remaining: 192,
    });
  });

  it("還沒估算出時間時 remaining 是 null", () => {
    const text =
      "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t64%; discharging; (no estimate) present: true";
    expect(parseBattery(text)).toEqual({
      percent: 64,
      external: false,
      remaining: null,
    });
  });

  it("沒有電池的桌機只回報外部電源", () => {
    expect(parseBattery("Now drawing from 'AC Power'")).toEqual({
      percent: null,
      external: true,
      remaining: null,
    });
  });
});

describe("parseMemory", () => {
  it("用 free 百分比算出使用率，並讀出壓力等級", () => {
    const text =
      "The system has 34359738368 (2097152 pages with a page size of 16384).\nSystem-wide memory free percentage: 54%";
    expect(parseMemory(text, "1")).toEqual({ used: 46, pressure: "normal" });
    expect(parseMemory(text, "2").pressure).toBe("warn");
    expect(parseMemory(text, "4").pressure).toBe("critical");
  });

  it("讀不到時回 null", () => {
    expect(parseMemory("", "")).toBeNull();
  });
});

describe("parseCpu", () => {
  it("把各程序 %cpu 加總再除以核心數", () => {
    expect(parseCpu("10", " 120.5\n 80.0\n  0.0\n")).toBeCloseTo(20.05);
  });

  it("不超過 100%", () => {
    expect(parseCpu("2", "300\n")).toBe(100);
  });
});

describe("parseNet", () => {
  it("只讀 <Link#> 那列，不重複計算 IPv6 列", () => {
    const text = [
      "Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll",
      "en0        1500  <Link#14>   62:b7:45:00:01:60 62098239     0 52086794897 31569367     0 10307345294     0",
      "en0        1500  fe80::448:2 fe80:e::448:223a: 62098239     - 52086794897 31569367     - 10307345294     -",
    ].join("\n");
    expect(parseNet(text)).toEqual({ rx: 52086794897, tx: 10307345294 });
  });

  it("沒有介面時回 null", () => {
    expect(parseNet("")).toBeNull();
  });
});

describe("netRate", () => {
  it("用前後兩次取樣算每秒位元組", () => {
    const prev = { rx: 1000, tx: 500, at: 0 };
    const next = { rx: 11000, tx: 1500, at: 5000 };
    expect(netRate(prev, next)).toEqual({ rx: 2000, tx: 200 });
  });

  it("第一次取樣或計數器歸零時沒有速率", () => {
    expect(netRate(null, { rx: 1, tx: 1, at: 1 })).toBeNull();
    expect(
      netRate({ rx: 9, tx: 9, at: 0 }, { rx: 1, tx: 1, at: 5000 }),
    ).toBeNull();
  });
});

describe("parseThermal", () => {
  it("沒有紀錄時是正常", () => {
    const text =
      "Note: No thermal warning level has been recorded\nNote: No performance warning level has been recorded\nNote: No CPU power status has been recorded";
    expect(parseThermal(text)).toEqual({ throttled: false, limit: 100 });
  });

  it("CPU_Speed_Limit 低於 100 是降頻", () => {
    expect(parseThermal("CPU_Speed_Limit \t= 72")).toEqual({
      throttled: true,
      limit: 72,
    });
  });
});

describe("formatBytes", () => {
  it("用 K / M / G 縮寫", () => {
    expect(formatBytes(0)).toBe("0K");
    expect(formatBytes(340 * 1024)).toBe("340K");
    expect(formatBytes(1.25 * 1024 * 1024)).toBe("1.3M");
    expect(formatBytes(2 * 1024 ** 3)).toBe("2.0G");
  });
});

describe("snapshot", () => {
  it("把一次 shell 輸出拆成全部欄位", () => {
    const stdout = [
      "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t70%; AC attached; not charging present: true",
      "System-wide memory free percentage: 54%",
      "1",
      "10",
      "50\n50",
      "en0  1500  <Link#14>  62:b7  1  0  6000  1  0  3000  0",
      "Note: No thermal warning level has been recorded",
    ].join(`\n${SEP}\n`);
    const prev = { net: { rx: 1000, tx: 1000, at: 0 } };
    const state = snapshot(stdout, prev, 5000);
    expect(state.battery.percent).toBe(70);
    expect(state.memory).toEqual({ used: 46, pressure: "normal" });
    expect(state.cpu).toBeCloseTo(10);
    expect(state.rate).toEqual({ rx: 1000, tx: 400 });
    expect(state.thermal.throttled).toBe(false);
  });
});

describe("battery deadline", () => {
  const batt = (est) => `Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t64%; discharging; ${est} present: true`;
  const out = (est) => [batt(est), "", "", "", "", "", ""].join(`\n${SEP}\n`);

  it("拿到估計值時設下截止時間", () => {
    expect(snapshot(out("3:12 remaining"), null, 1000).deadline).toBe(1000 + 192 * 60000);
  });

  it("10 分鐘內沿用原本的截止時間，不理會估計值的跳動", () => {
    const first = snapshot(out("3:12 remaining"), null, 0);
    expect(snapshot(out("2:00 remaining"), first, 9 * 60000).deadline).toBe(first.deadline);
  });

  it("滿 10 分鐘用新的估計值重新對時", () => {
    const first = snapshot(out("3:12 remaining"), null, 0);
    expect(snapshot(out("2:00 remaining"), first, 10 * 60000).deadline).toBe(10 * 60000 + 120 * 60000);
  });

  it("估計值暫時消失時沿用原本的截止時間", () => {
    const first = snapshot(out("3:12 remaining"), null, 0);
    expect(snapshot(out("(no estimate)"), first, 5000).deadline).toBe(first.deadline);
  });

  it("沒有估計值或插電時沒有截止時間", () => {
    expect(snapshot(out("(no estimate)"), null, 0).deadline).toBeNull();
    const first = snapshot(out("3:12 remaining"), null, 0);
    const ac = ["Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t64%; AC attached; not charging present: true", "", "", "", "", "", ""].join(`\n${SEP}\n`);
    expect(snapshot(ac, first, 5000).deadline).toBeNull();
  });
});

describe("countdown", () => {
  it("格式化成 HH:MM:SS，不會變成負數", () => {
    expect(countdown(3 * 3600000 + 12 * 60000 + 5000, 0)).toBe("03:12:05");
    expect(countdown(0, 5000)).toBe("00:00:00");
  });
});

describe("parseCharge", () => {
  const ioreg = (charging, power) =>
    `    "IsCharging" = ${charging}\n    "BatteryData" = {"CurrentCapacity"=32,"BatteryPower"=${power},"FullyCharged"=0}`;

  it("充電中回傳充進電池的瓦數", () => {
    expect(parseCharge(ioreg("Yes", 101199))).toBeCloseTo(101.199);
  });

  it("沒在充電就是 null", () => {
    expect(parseCharge(ioreg("No", 0))).toBeNull();
  });

  it("沒有電池（桌機）就是 null", () => {
    expect(parseCharge("")).toBeNull();
  });
});

const raw = {
  idle: 100, kernel: 200, user: 100,
  memTotal: 16e9, memAvail: 4e9,
  ac: 1, percent: 80, life: -1,
  maxMhz: 3000, limitMhz: 3000,
  nic: 4, rx: 1000, tx: 2000,
};

describe("cpuLoad", () => {
  it("用前後兩次 GetSystemTimes 的差算使用率（核心時間已含閒置）", () => {
    const prev = { idle: 100, kernel: 200, user: 100 };
    expect(cpuLoad(prev, { idle: 150, kernel: 400, user: 200 })).toBeCloseTo((1 - 50 / 300) * 100);
  });

  it("沒有前一次取樣、時間沒前進或計數器倒退時回 null", () => {
    const t = { idle: 10, kernel: 20, user: 10 };
    expect(cpuLoad(null, t)).toBeNull();
    expect(cpuLoad(t, t)).toBeNull();
    expect(cpuLoad({ idle: 50, kernel: 100, user: 0 }, { idle: 40, kernel: 200, user: 0 })).toBeNull();
  });
});

describe("winBattery", () => {
  it("插電是外部電源；放電時剩餘秒數換成分鐘，還沒估出（-1）是 null", () => {
    expect(winBattery({ ac: 1, percent: 80, life: -1 })).toEqual({ percent: 80, external: true, remaining: null });
    expect(winBattery({ ac: 0, percent: 64, life: 7200 })).toEqual({ percent: 64, external: false, remaining: 120 });
    expect(winBattery({ ac: 0, percent: 64, life: -1 }).remaining).toBeNull();
  });

  it("沒有電池的桌機、百分比未知（255）或電源狀態未知（255）只回報外部電源", () => {
    expect(winBattery({ ac: 1, percent: 255, life: -1 })).toEqual({ percent: null, external: true, remaining: null });
    expect(winBattery({ ac: 0, percent: 255, life: -1 }).external).toBe(true);
    expect(winBattery({ ac: 255, percent: 50, life: -1 }).external).toBe(true);
  });
});

describe("winMemory", () => {
  it("用可用量算使用率；90% 起是 warn，95% 起是 critical", () => {
    expect(winMemory({ memTotal: 16e9, memAvail: 4e9 })).toEqual({ used: 75, pressure: "normal" });
    expect(winMemory({ memTotal: 1000, memAvail: 100 }).pressure).toBe("warn");
    expect(winMemory({ memTotal: 1000, memAvail: 50 }).pressure).toBe("critical");
  });

  it("讀不到總量時回 null", () => {
    expect(winMemory({ memTotal: 0, memAvail: 0 })).toBeNull();
  });
});

describe("winThermal", () => {
  it("limit 是速度上限占最高速度的百分比，加速時夾在 100", () => {
    expect(winThermal({ maxMhz: 3000, limitMhz: 3000 })).toEqual({ throttled: false, limit: 100 });
    expect(winThermal({ maxMhz: 3000, limitMhz: 2100 })).toEqual({ throttled: true, limit: 70 });
    expect(winThermal({ maxMhz: 3000, limitMhz: 3500 }).limit).toBe(100);
  });

  it("讀不到最高速度時回 null", () => {
    expect(winThermal({ maxMhz: 0, limitMhz: 0 })).toBeNull();
  });
});

describe("snapshotWindows", () => {
  it("第一次取樣沒有 CPU 與網路速率；Windows 沒有充電瓦數；找不到網卡時沒有網路資料", () => {
    const state = snapshotWindows(raw, null, 1000);
    expect(state.cpu).toBeNull();
    expect(state.rate).toBeNull();
    expect(state.memory).toEqual({ used: 75, pressure: "normal" });
    expect(state.charge).toBeNull();
    expect(snapshotWindows({ ...raw, rx: null, tx: null }, null, 1000).net).toBeNull();
  });

  it("第二次取樣用前後差算 CPU 與每秒網路位元組；換了網卡不算速率；計數器不能用時沿用上次的 CPU", () => {
    const first = snapshotWindows(raw, null, 0);
    const second = snapshotWindows({ ...raw, idle: 150, kernel: 400, user: 200, rx: 6000, tx: 3000 }, first, 5000);
    expect(second.cpu).toBeCloseTo((1 - 50 / 300) * 100);
    expect(second.rate).toEqual({ rx: 1000, tx: 200 });
    expect(snapshotWindows({ ...raw, nic: 11, rx: 6000, tx: 3000 }, first, 5000).rate).toBeNull();
    expect(snapshotWindows(raw, { ...first, cpu: 42 }, 5000).cpu).toBe(42);
  });

  it("放電時用 Windows 估的秒數設下截止時間", () => {
    const state = snapshotWindows({ ...raw, ac: 0, life: 3600 }, null, 1000);
    expect(state.deadline).toBe(1000 + 60 * 60000);
  });
});

describe("startMachine", () => {
  it("載入時 window() 還是 null：下一輪再判斷平台，Windows 改讀 host.ps1", async () => {
    const waits = [];
    const commands = [];
    herdr.window = () => (waits.length < 1 ? null : { platform: "windows" });
    herdr.exec = async (command) => {
      commands.push(command);
      return { code: 0, stdout: command === "sh" ? "" : JSON.stringify(raw) };
    };
    const cx = {
      notify() {},
      sleep: async (ms) => {
        waits.push(ms);
        if (waits.length === 2) throw new Error("stop");
      },
    };
    let polling;
    startMachine({ spawn: (run) => (polling = run(cx)) });
    await expect(polling).rejects.toThrow("stop");
    expect(commands).toEqual(["sh", "powershell"]);
    expect(waits).toEqual([5000, 8000]);
    expect(machine().memory).toEqual({ used: 75, pressure: "normal" });
  });
});

describe("powerSource", () => {
  const m = (battery) => ({ battery });
  it("還沒讀到資料時兩塊牌都不亮", () => {
    expect(powerSource(null)).toEqual({ source: null, low: false });
  });
  it("沒有電池（桌機）算外部電源", () => {
    expect(powerSource(m({ percent: null, external: true, remaining: null }))).toEqual({ source: "external", low: false });
  });
  it("插電中是外部電源，電量低也不算 low", () => {
    expect(powerSource(m({ percent: 10, external: true, remaining: null }))).toEqual({ source: "external", low: false });
  });
  it("用電池是內部電源，20% 以下為 low", () => {
    expect(powerSource(m({ percent: 20, external: false, remaining: 90 }))).toEqual({ source: "internal", low: false });
    expect(powerSource(m({ percent: 19, external: false, remaining: 30 }))).toEqual({ source: "internal", low: true });
  });
});
