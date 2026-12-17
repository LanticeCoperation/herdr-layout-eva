// Pure work on Claude Code transcript lines (no Herdr imports, so node can test it).

const USE = /"type":"tool_use","id":"([^"]*)","name":"([^"]*)"(?:,"input":\{"file_path":"((?:[^"\\]|\\.)*)")?/;

/** The scan's "N" lines as [tool use id, { name, file }]. */
export function namesOf(stdout) {
  const out = [];
  for (const line of stdout.split("\n")) {
    const m = line.startsWith("N\t") && USE.exec(line);
    if (!m) continue;
    let file = null;
    try { file = m[3] === undefined ? null : JSON.parse(`"${m[3]}"`); } catch { /* keep the name */ }
    out.push([m[1], { name: m[2], file }]);
  }
  return out;
}

/** The scan's "S" lines: [path, bytes read so far]. */
export const offsetsOf = (stdout) =>
  stdout.split("\n").filter((l) => l.startsWith("S\t")).map((l) => {
    const [, size, ...path] = l.trimEnd().split("\t");
    return [path.join("\t"), Number(size)];
  });

const BROWSER = /chrome|browser|playwright|puppeteer/i;

/** Where an image came from: "web" (a browser tool), "file" (Read) or "tool" (anything else). */
export const kindOf = (name) => (!name ? "tool" : name === "Read" ? "file" : name.startsWith("mcp__") && BROWSER.test(name) ? "web" : "tool");

export function shortUrl(url) {
  const m = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)(.*)$/i.exec(url);
  if (!m) return url;
  return m[2].replace(/^\/(?=#|$)/, "") || m[1];
}

// What a browser result says it shows: the last page it went to, else the tab it ran on.
function pageOf(texts, all) {
  for (const t of [...texts].reverse()) {
    const m = /navigated to (\S+)/i.exec(t);
    if (m) return shortUrl(m[1]);
  }
  const text = all.join("\n"), tab = /Executed on tabId: (\S+)/.exec(text)?.[1];
  if (!tab) return "";
  for (const m of text.matchAll(/tabId (\S+): "(.*?)" \("([^"]*)"\)/g)) if (m[1] === tab) return shortUrl(m[3]) || m[2];
  return "";
}

/** The images in one transcript line: { id, at, kind, tool, caption, type, data }. Throws on half a line. */
export function shotsOf(line, names) {
  const r = JSON.parse(line), out = [];
  if (!Array.isArray(r.message?.content)) return out;
  for (const block of r.message.content) {
    if (block?.type !== "tool_result" || !Array.isArray(block.content)) continue;
    const use = names.get(block.tool_use_id), kind = kindOf(use?.name), texts = [];
    const all = block.content.filter((x) => x?.type === "text").map((x) => x.text ?? "");
    let n = 0;
    for (const x of block.content) {
      if (x?.type === "text") texts.push(x.text ?? "");
      if (x?.type !== "image" || x.source?.type !== "base64" || !x.source.data) continue;
      out.push({
        id: `${block.tool_use_id}#${n++}`,
        at: Date.parse(r.timestamp) || 0,
        kind,
        tool: (use?.name ?? "").split("__").pop(),
        caption: kind === "web" ? pageOf(texts, all) : use?.file ? use.file.split(/[\\/]/).pop() : "",
        type: (x.source.media_type ?? "image/png").split("/")[1].replace("jpeg", "jpg").replace(/[^a-z\d]/g, ""),
        data: x.source.data,
      });
    }
  }
  return out;
}

/** { w, h } of PNG, JPEG, GIF or WebP bytes, or null. */
export function sizeOf(b) {
  const be = (i) => (b[i] << 8) | b[i + 1], le = (i) => b[i] | (b[i + 1] << 8);
  if (b[0] === 0x89 && b[1] === 0x50) return { w: be(18), h: be(22) };
  if (b[0] === 0x47 && b[1] === 0x49) return { w: le(6), h: le(8) };
  if (b[0] === 0x52 && b[8] === 0x57) {
    if (b[15] === 0x58) return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (b[15] === 0x4c) return { w: 1 + (le(21) & 0x3fff), h: 1 + (((b[22] >> 6) | (b[23] << 2) | (b[24] << 10)) & 0x3fff) };
    return { w: le(26) & 0x3fff, h: le(28) & 0x3fff };
  }
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be(i + 7), h: be(i + 5) };
    i += m === 0xff ? 1 : 2 + be(i + 2);
  }
  return null;
}

/** The session file that belongs to a terminal: by its program's pid, else the only one named like its title. */
export function pickSession(sessions, { pids, title }) {
  const byPid = sessions.find((s) => pids.includes(s.pid));
  if (byPid) return byPid;
  const named = title ? sessions.filter((s) => s.name === title) : [];
  return named.length === 1 ? named[0] : null;
}

/** Newest first, the newest `most` browser shots and `most` others: [kept, dropped]. */
export function trim(shots, most) {
  const count = { web: 0, rest: 0 }, kept = [], dropped = [];
  for (const s of [...shots].sort((a, b) => b.at - a.at)) (++count[s.kind === "web" ? "web" : "rest"] <= most ? kept : dropped).push(s);
  return [kept, dropped];
}

// What the person deleted, saved: a transcript read again from its start would bring it back.
// A list of { session, before, ids }, the session touched last at the end: shots up to `before`
// are gone (a clearing), and so are those in `ids`.
const HIDE_SESSIONS = 50, HIDE_IDS = 300;
const saved = (list) => (Array.isArray(list) ? list : []);

/** The list with one more shot deleted ({ id }), or everything up to a time ({ before }). */
export function hide(list, session, { id, before }) {
  const was = saved(list).find((e) => e.session === session) ?? { session, before: 0, ids: [] };
  const now = id === undefined ? { session, before, ids: [] } : { ...was, ids: [...was.ids, id].slice(-HIDE_IDS) };
  return [...saved(list).filter((e) => e.session !== session), now].slice(-HIDE_SESSIONS);
}

export function isHidden(list, session, shot) {
  const e = saved(list).find((x) => x.session === session);
  return Boolean(e) && (shot.at <= e.before || e.ids.includes(shot.id));
}

/** Image size in a box, never over `max` times its own. */
export function fit(size, w, h, max = 1) {
  const k = Math.min(w / size.w, h / size.h, max);
  return { w: Math.max(1, Math.round(size.w * k)), h: Math.max(1, Math.round(size.h * k)) };
}
