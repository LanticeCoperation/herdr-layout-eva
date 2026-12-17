# New image results in a Claude Code session, for Linux. scan.ps1 does the same on Windows.
#   sh scan.sh <out folder> <transcript> <bytes already read> <sub-agents folder> [<path>=<bytes>] ...
# Prints   S <tab> bytes <tab> path    how far a transcript was read
#          N <tab> "type":"tool_use",…  a tool use: its id, name and file
# and writes each line holding an image to <out>/<transcript number>-<line>; 0 is the session itself.
# Browser tools end their results with "Tab Context": those lines are counted apart (w-…), so
# image files an agent read (x-…) can't push its screenshots out.
LC_ALL=C; export LC_ALL
out=$1 main=$2 off=$3 subs=$4; shift 4
tab=$(printf '\t')

take() { # file, number, bytes read, most lines of each sort
  size=$(wc -c < "$1") || return 0
  size=$((size)); from=$3
  [ "$from" -gt "$size" ] && from=0
  if [ "$size" -gt "$from" ]; then
    # A line still being written: look again next time.
    [ -z "$(tail -c "+$size" "$1" | head -c 1)" ] || return 0
    part() { tail -c "+$((from + 1))" "$1" | head -c "$((size - from))"; }
    part "$1" | grep -aoE '"type":"tool_use","id":"[^"]*","name":"[^"]*"(,"input":\{"file_path":"([^"\\]|\\.)*")?' | sed "s/^/N$tab/"
    images() { part "$1" | grep -a '"type":"image"' | grep -a '"tool_use_id"' | grep -av '^{"type":"api-request-blob"'; }
    images "$1" | grep -a 'Tab Context' | tail -n "$4" | split -l 1 -a 3 - "$out/$2-w"
    images "$1" | grep -av 'Tab Context' | tail -n "$4" | split -l 1 -a 3 - "$out/$2-x"
  fi
  printf 'S\t%s\t%s\n' "$size" "$1"
}

take "$main" 0 "$off" 20
n=0
ls -t "$subs"/*.jsonl 2>/dev/null | head -n 8 | while IFS= read -r f; do
  n=$((n + 1)); from=0; most=3
  for known in "$@"; do
    case "$known" in "$f="*) from=${known##*=}; most=20 ;; esac
  done
  take "$f" "$n" "$from" "$most"
done
exit 0
