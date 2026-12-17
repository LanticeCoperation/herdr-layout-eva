// Finding plans with sh, on macOS and Linux (and in WSL). No Herdr imports, so tests run it.
// From each folder up to / (never the home folder or above it), the first one with dated
// plans wins. Same folders and names as the PowerShell in core.js.
// stat is the one command that differs: GNU takes -c, BSD (macOS) takes -f.
export const SCAN_SH = `
if stat -c %Y / >/dev/null 2>&1; then stamp() { stat -c '%.3Y %.3W %n' "$@"; }
else stamp() { stat -f '%Fm %FB %N' "$@"; }; fi
for d in "$@"; do
  while :; do
    case "$d" in /|//|.|"") break ;; esac
    case "\${HOME%/}/" in "\${d%/}"/*) break ;; esac
    found=
    for s in specs docs/superpowers/plans docs/superpowers/specs docs/plans plans; do
      [ -d "$d/$s" ] || continue
      for f in "$d/$s"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]-*.md; do
        case "$f" in *附件*) continue ;; esac
        [ -f "$f" ] || continue
        [ -n "$found" ] || { found=1; printf 'R %s\\n' "$d"; }
        printf 'F '; stamp "$f"
      done
    done
    if [ -n "$found" ]; then
      for s in specs docs/superpowers/plans docs/superpowers/specs docs/plans plans; do
        if [ -d "$d/$s" ]; then printf 'D %s\\n' "$d/$s"; fi
      done
      exit 0
    fi
    up=$(dirname "$d")
    [ "$up" = "$d" ] && break
    d=$up
  done
done
exit 0
`;

/** SCAN_SH's output as { root, dirs, files: [{ path, mtime, born }] }, newest first, or null. */
export function parseScan(text, limit = 40) {
  let root = null;
  const dirs = [], files = [];
  for (const line of text.split("\n")) {
    const rest = line.slice(2);
    if (line.startsWith("R ")) root = rest;
    else if (line.startsWith("D ")) dirs.push(rest);
    else if (line.startsWith("F ")) {
      const m = /^([\d.]+) (\S+) (.+)$/.exec(rest);
      if (!m) continue;
      const mtime = Math.round(Number(m[1]) * 1000), born = Math.round(Number(m[2]) * 1000);
      // Some filesystems keep no creation time (0 or "-"): the last change stands in.
      files.push({ path: m[3], mtime, born: born > 0 ? born : mtime });
    }
  }
  if (!root) return null;
  files.sort((a, b) => b.mtime - a.mtime);
  return { root, dirs, files: files.slice(0, limit) };
}
