// Host readouts for the command deck: CPU, memory, network, thermal state, power
// and the watts going into the battery while it charges.
// macOS: one `sh -c` every POLL ms prints every source, split by SEP; no sudo.
// Windows: one PowerShell run of host.ps1 every WINDOWS_POLL ms.
import { exec, window, appHome } from "herdr";

export const SEP = "@@EVA@@";
const POLL = 5000;
// A PowerShell run costs 1-2 s.
const WINDOWS_POLL = 8000;

const SCRIPT = [
  "pmset -g batt",
  "memory_pressure -Q",
  "sysctl -n kern.memorystatus_vm_pressure_level",
  "sysctl -n hw.ncpu",
  "ps -A -o %cpu=",
  "i=$(route -n get default 2>/dev/null | awk '/interface:/{print $2}'); netstat -ibn -I \"${i:-en0}\"",
  "pmset -g therm",
  "ioreg -rn AppleSmartBattery | grep -E '\"IsCharging\" = |\"BatteryData\" = '",
].join(`; echo ${SEP}; `);

export function parseBattery(text) {
  const external = !/'Battery Power'/.test(text);
  const cell = text.match(/(\d+)%;\s*([^;]+);\s*(?:(\d+):(\d+) remaining)?/);
  if (!cell) return { percent: null, external, remaining: null };
  const discharging = cell[2].trim() === "discharging";
  const remaining =
    discharging && cell[3] != null
      ? Number(cell[3]) * 60 + Number(cell[4])
      : null;
  return { percent: Number(cell[1]), external, remaining };
}

const PRESSURE = { 1: "normal", 2: "warn", 4: "critical" };
export function parseMemory(text, level) {
  const free = text.match(/free percentage:\s*(\d+)%/);
  if (!free) return null;
  return {
    used: 100 - Number(free[1]),
    pressure: PRESSURE[level.trim()] ?? "normal",
  };
}

// ps %cpu is per core: the sum over all processes, divided by the core count.
export function parseCpu(cores, ps) {
  const total = ps
    .split("\n")
    .reduce((sum, value) => sum + (Number(value) || 0), 0);
  return Math.min(100, total / (Number(cores) || 1));
}

// netstat lists an interface once per address with the same counters: read the link row only.
export function parseNet(text) {
  const row = text.split("\n").find((l) => /<Link#\d+>/.test(l));
  if (!row) return null;
  // ... Ibytes Opkts Oerrs Obytes Coll. Count from the end: Address can be blank.
  const cols = row.trim().split(/\s+/).map(Number);
  return { rx: cols.at(-5), tx: cols.at(-2) };
}

export function netRate(prev, next) {
  if (
    !prev ||
    !next ||
    next.at <= prev.at ||
    next.rx < prev.rx ||
    next.tx < prev.tx
  )
    return null;
  const seconds = (next.at - prev.at) / 1000;
  return {
    rx: (next.rx - prev.rx) / seconds,
    tx: (next.tx - prev.tx) / seconds,
  };
}

// Watts into the battery (BatteryData.BatteryPower, mW), only while charging.
// The battery gauge refreshes it every 20-60 s. No battery (a desktop Mac): null.
export function parseCharge(text) {
  if (!/"IsCharging" = Yes/.test(text)) return null;
  const mw = text.match(/"BatteryData" = \{[^}]*"BatteryPower"=(\d+)/);
  return mw ? Number(mw[1]) / 1000 : null;
}

// Apple Silicon has no sudo-free temperature reading; pmset only reports throttling.
export function parseThermal(text) {
  const limit = text.match(/CPU_Speed_Limit\s*=\s*(\d+)/);
  const value = limit ? Number(limit[1]) : 100;
  return { throttled: value < 100, limit: value };
}

export function formatBytes(bytes) {
  const k = bytes / 1024;
  if (k < 1000) return `${Math.round(k)}K`;
  if (k < 1024 * 1000) return `${(k / 1024).toFixed(1)}M`;
  return `${(k / 1024 / 1024).toFixed(1)}G`;
}

// macOS estimates whole minutes and revises them often. Count down locally from a
// deadline and take macOS's estimate again only every RESYNC; a lost estimate keeps it.
const RESYNC = 10 * 60000;
function deadline(battery, prev, now) {
  if (!battery || battery.external) return { deadline: null, anchoredAt: null };
  const fresh = prev?.deadline != null && now - prev.anchoredAt < RESYNC;
  if (fresh || (battery.remaining == null && prev?.deadline != null)) return { deadline: prev.deadline, anchoredAt: prev.anchoredAt };
  if (battery.remaining == null) return { deadline: null, anchoredAt: null };
  return { deadline: now + battery.remaining * 60000, anchoredAt: now };
}

export function countdown(deadline, now) {
  const seconds = Math.max(0, Math.round((deadline - now) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

// Which supply the 外部 / 内部 plates light: null until the first reading. Low: under 20% on battery.
export function powerSource(m) {
  const battery = m?.battery;
  if (!battery) return { source: null, low: false };
  if (battery.external) return { source: "external", low: false };
  return { source: "internal", low: battery.percent != null && battery.percent < 20 };
}

// Discharging: the deck redraws every second so the countdown ticks.
export const ticking = () => state?.battery?.external === false;

export function snapshot(stdout, prev, now) {
  const [
    batt = "",
    pressure = "",
    level = "",
    cores = "",
    ps = "",
    netstat = "",
    therm = "",
    charge = "",
  ] = stdout.split(SEP).map((s) => s.trim());
  const counters = parseNet(netstat);
  const net = counters && { ...counters, at: now };
  const battery = parseBattery(batt);
  return {
    battery,
    ...deadline(battery, prev, now),
    memory: parseMemory(pressure, level),
    cpu: parseCpu(cores, ps),
    net,
    rate: netRate(prev?.net, net),
    thermal: parseThermal(therm),
    charge: parseCharge(charge),
  };
}

// GetSystemTimes: kernel time includes idle time.
export function cpuLoad(prev, next) {
  if (!prev || !next) return null;
  const total = next.kernel + next.user - (prev.kernel + prev.user);
  const idle = next.idle - prev.idle;
  if (!(total > 0) || idle < 0) return null;
  return Math.max(0, (1 - idle / total) * 100);
}

// GetSystemPowerStatus: ac 0 = on battery, 1 = plugged in, 255 = unknown; percent 255 and
// life -1 (seconds) = unknown. Without a percent there is no battery row to draw: report external.
export function winBattery(raw) {
  const percent = raw.percent <= 100 ? raw.percent : null;
  return {
    percent,
    external: percent == null || raw.ac !== 0,
    remaining: raw.ac === 0 && raw.life >= 0 ? raw.life / 60 : null,
  };
}

// Windows has no memory-pressure level; "available" counts the standby cache, as Task Manager does.
export function winMemory(raw) {
  if (!(raw.memTotal > 0)) return null;
  const used = (1 - raw.memAvail / raw.memTotal) * 100;
  return { used, pressure: used >= 95 ? "critical" : used >= 90 ? "warn" : "normal" };
}

export function winThermal(raw) {
  if (!(raw.maxMhz > 0)) return null;
  const limit = Math.min(100, Math.round((raw.limitMhz / raw.maxMhz) * 100));
  return { throttled: limit < 100, limit };
}

export function snapshotWindows(raw, prev, now) {
  const times = { idle: raw.idle, kernel: raw.kernel, user: raw.user };
  const net = raw.rx != null && raw.tx != null ? { nic: raw.nic, rx: raw.rx, tx: raw.tx, at: now } : null;
  const battery = winBattery(raw);
  return {
    battery,
    ...deadline(battery, prev, now),
    memory: winMemory(raw),
    cpu: cpuLoad(prev?.times, times) ?? prev?.cpu ?? null,
    times,
    net,
    // Another adapter's counters are no baseline.
    rate: prev?.net?.nic === net?.nic ? netRate(prev?.net, net) : null,
    thermal: winThermal(raw),
    // Charging watts are not read on Windows.
    charge: null,
  };
}

async function readWindows() {
  const r = await exec(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", `${appHome()}/mods/eva-chrome/host.ps1`],
    { timeout: 30000 },
  );
  if (r.code !== 0) throw new Error(r.stderr || "host.ps1 failed");
  return JSON.parse(r.stdout.trim());
}

let state = null;
export const machine = () => state;

export function startMachine(cx) {
  cx.spawn(async (cx) => {
    let onWindows = null;
    for (;;) {
      onWindows ??= window() ? window().platform === "windows" : null;
      try {
        state = onWindows
          ? snapshotWindows(await readWindows(), state, Date.now())
          : snapshot((await exec("sh", ["-c", SCRIPT])).stdout, state, Date.now());
      } catch {
        // Keep the last reading; the next poll tries again.
      }
      cx.notify();
      await cx.sleep(onWindows ? WINDOWS_POLL : POLL);
    }
  });
}
