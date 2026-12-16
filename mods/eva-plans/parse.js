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

// One line, no quotes or backticks: it travels through a shell's command line.
export function promptFor(rel, task) {
  const file = rel.replace(/\\/g, "/");
  const guard = "開始前先看 git 狀態，若有其他人進行中的修改，不要覆蓋，先告訴我。文件寫明要由我確認或決定的事，停下來問我。";
  if (task)
    return `請執行計劃書 ${file} 的任務 ${task.id}（${task.title}），只做這一項。先讀完整份計劃書；相依的任務若還沒完成，先告訴我。${guard}完成後依計劃書的驗收條件驗證並回報。`;
  return `請執行計劃書 ${file}。先讀完整份計劃書，確認哪些任務已經完成，再依任務清單的順序做剩下的任務。${guard}每完成一項就依驗收條件驗證並回報。`;
}

export function when(ms, now = Date.now()) {
  const d = new Date(ms), n = new Date(now);
  const two = (x) => String(x).padStart(2, "0");
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.toDateString() === n.toDateString()) return `今天 ${time}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}
