# SYNC RATE reader for Windows: one PowerShell run per poll, one JSON object on stdout.
#   win.ps1 T|<address>|<shell pid>|<program key>|<folder>|<title, URI-encoded> ...   one per local agent terminal
#           S|<transcript path>|<bytes already counted> ...      what the last poll saw
# Finds each agent below its terminal's shell in the Windows process table (a fish.exe
# nests several fish.exe, so pgrep-style single levels don't reach it), then returns the raw
# lines sync.js parses: usage lines, compaction lines, settings. Nothing is parsed here.
# Antigravity isn't found by pid: by its folder's conversation (see Agy below).
# Also returns each agent's task list: Claude Code's ~/.claude/tasks/<session id>/*.json, Antigravity's
# last update_steps line and last user-input line (that line holds the person's message text).
# Reads only token counts, session ids, compaction markers, sizes and task lists. Nothing leaves the machine.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$nl = [char]10
$home_ = $env:USERPROFILE
$LINE_LIMIT = 2000000   # a line this long is an image or a huge tool result, never a usage line
$TAIL_WINDOWS = 4e6, 64e6, 0   # bytes read for the latest usage, widening only while a window has no match
$TREE_DEPTH = 8         # levels below a terminal's shell: a Cygwin fish nests two fish.exe before the agent
$BIG_TRANSCRIPT = 2e9   # bytes: a first compaction scan of a bigger transcript is skipped
$CODEX_FILES = 40       # newest rollouts to look at; no age limit: an idle agent writes nothing for days

# The agent is still writing its files: open them shared (ReadLines would be refused).
function OpenShared([string]$path) { [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite') }

# Lines of $file past byte $from that contain $needle: the last $keep of them.
# Chunked IndexOf, so a transcript of gigabytes costs I/O and not per-line PowerShell.
function Scan([string]$file, [long]$from, [string]$needle, [int]$keep, [bool]$dropFirst) {
  $found = New-Object 'System.Collections.Generic.Queue[string]'
  $fs = OpenShared $file
  try {
    if ($from -gt 0) { [void]$fs.Seek($from, 'Begin') }
    $sr = New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8, $false, 65536)
    $buf = New-Object char[] 4194304
    $carry = ''
    while (($n = $sr.Read($buf, 0, $buf.Length)) -gt 0) {
      $text = $carry + [string]::new($buf, 0, $n)
      $cut = $text.LastIndexOf($nl)
      if ($cut -lt 0) { $carry = $text; continue }
      $block = $text.Substring(0, $cut)
      $carry = $text.Substring($cut + 1)
      if ($dropFirst) {              # a window that starts mid-line
        $dropFirst = $false
        $first = $block.IndexOf($nl)
        $block = if ($first -lt 0) { '' } else { $block.Substring($first + 1) }
      }
      $i = $block.IndexOf($needle, [StringComparison]::Ordinal)
      while ($i -ge 0) {
        $s = $block.LastIndexOf($nl, $i) + 1
        $e = $block.IndexOf($nl, $i); if ($e -lt 0) { $e = $block.Length }
        if ($e - $s -le $LINE_LIMIT) {
          $found.Enqueue($block.Substring($s, $e - $s))
          if ($found.Count -gt $keep) { [void]$found.Dequeue() }
        }
        $i = if ($e -ge $block.Length) { -1 } else { $block.IndexOf($needle, $e, [StringComparison]::Ordinal) }
      }
    }
    # The last line may have no newline yet.
    if (-not $dropFirst -and $carry.Length -gt 0 -and $carry.Length -le $LINE_LIMIT -and $carry.Contains($needle)) {
      $found.Enqueue($carry); if ($found.Count -gt $keep) { [void]$found.Dequeue() }
    }
  } finally { $fs.Dispose() }
  return ($found.ToArray() -join "`n")
}

# The last lines holding $needle: the file's last 4 MB, then 64 MB, then all of it.
function Tail([string]$file, [string]$needle, [int]$keep) {
  $size = (Get-Item -LiteralPath $file).Length
  foreach ($bytes in $TAIL_WINDOWS) {
    $from = if ($bytes -gt 0 -and $size -gt $bytes) { [long]($size - $bytes) } else { 0 }
    $text = Scan $file $from $needle $keep ($from -gt 0)
    if ($text) { return $text }
    if ($from -eq 0) { break }
  }
  return ''
}

$terminals = @(); $seen = @{}
foreach ($a in $args) {
  $p = "$a".Split('|')
  if ($p[0] -eq 'T') {
    $p = "$a".Split('|', 6)
    $title = if ($p.Count -gt 5 -and $p[5]) { [Uri]::UnescapeDataString($p[5]) } else { '' }
    $tpid = 0; [void][int]::TryParse("$($p[2])", [ref]$tpid)
    $terminals += , @{ address = $p[1]; pid = $tpid; key = $p[3]; cwd = $p[4]; title = $title }
  }
  elseif ($p[0] -eq 'S') { $seen[$p[1]] = [long]$p[2] }
}

$table = @{}; $kids = @{}
foreach ($x in (Get-CimInstance Win32_Process)) {
  $table[[int]$x.ProcessId] = $x
  if (-not $kids.ContainsKey([int]$x.ParentProcessId)) { $kids[[int]$x.ParentProcessId] = New-Object System.Collections.ArrayList }
  [void]$kids[[int]$x.ParentProcessId].Add([int]$x.ProcessId)
}
function Below([int]$root, [int]$depth = $TREE_DEPTH) {
  $out = @($root)
  if ($depth -gt 0 -and $kids.ContainsKey($root)) {
    foreach ($k in $kids[$root]) {
      # A child older than its parent belongs to an earlier process that had the parent's pid.
      if ($table[$k].CreationDate -ge $table[$root].CreationDate) { $out += Below $k ($depth - 1) }
    }
  }
  return $out
}

function Settings {
  if ($null -eq $script:settings) {
    $f = Join-Path $home_ '.claude\settings.json'
    $script:settings = if (Test-Path -LiteralPath $f) { [IO.File]::ReadAllText($f) } else { '{}' }
  }
  return $script:settings
}

# procStart (undocumented) is the writer's creation time: a mismatch is a file left by an earlier process with this pid.
function Alive($session, [int]$id) {
  if (-not $table.ContainsKey($id)) { return $false }
  $born = $table[$id].CreationDate
  return -not ($born -and "$($session.procStart)" -match '^\d{18}$' -and [Math]::Abs([long]$session.procStart - $born.ToFileTimeUtc()) -gt 1e7)
}

function TranscriptOf($session) {
  $folder = $session.cwd -replace '[^A-Za-z0-9]', '-'
  $file = Join-Path $home_ ".claude\projects\$folder\$($session.sessionId).jsonl"
  if (Test-Path -LiteralPath $file) { return $file }
  # A daemon job records its transcript in its state file.
  if ($session.jobId) {
    $sf = Join-Path $home_ ".claude\jobs\$($session.jobId)\state.json"
    if (Test-Path -LiteralPath $sf) {
      $path = ([IO.File]::ReadAllText($sf) | ConvertFrom-Json).linkScanPath
      if ($path -and (Test-Path -LiteralPath $path)) { return $path }
    }
  }
  return $null
}

# Claude Code's daemon runs sessions as background jobs: the terminal holds only a client, and
# the session file carries the daemon worker's pid. The terminal's title is the session's name,
# so a live session whose name is exactly that title, and only one, is the agent's.
function ClaudeByTitle([string]$title) {
  if (-not $title) { return $null }
  $dir = Join-Path $home_ '.claude\sessions'
  if (-not (Test-Path -LiteralPath $dir)) { return $null }
  $hits = @()
  foreach ($f in (Get-ChildItem -LiteralPath $dir -File -Filter '*.json')) {
    try { $s = [IO.File]::ReadAllText($f.FullName) | ConvertFrom-Json } catch { continue }
    if ("$($s.name)" -ne $title -or -not $s.pid -or -not (Alive $s ([int]$s.pid))) { continue }
    $hits += , $s
  }
  if ($hits.Count -ne 1) { return $null }
  return $hits[0]
}

# The session's task list (TaskCreate / TaskUpdate): one small <id>.json per task in
# ~/.claude/tasks/<session id>/, status and activeForm included. Raw file texts; sync.js parses them.
function ClaudeTasks([string]$id) {
  if ($id -notmatch '^[0-9a-f-]{36}$') { return @() }
  $dir = Join-Path $home_ ".claude\tasks\$id"
  if (-not (Test-Path -LiteralPath $dir)) { return @() }
  $out = @()
  foreach ($f in (Get-ChildItem -LiteralPath $dir -File -Filter '*.json')) {
    try { $out += , [IO.File]::ReadAllText($f.FullName) } catch { }   # one mid-write: the rest still count
  }
  # Claude Code deletes a list's files once all of it is done and keeps .highwatermark (the last id):
  # a folder with only that had a list, and it finished.
  if (-not $out.Count -and (Test-Path -LiteralPath (Join-Path $dir '.highwatermark'))) { $out = @('{"finished":true}') }
  return , $out
}

# The last line of a file (its last 256 KB): '' when that holds no whole line.
function LastLine([string]$file) {
  $fs = OpenShared $file
  try {
    $n = [Math]::Min($fs.Length, 262144)
    [void]$fs.Seek(-$n, 'End')
    $buf = New-Object byte[] $n
    $read = $fs.Read($buf, 0, $n)
  } finally { $fs.Dispose() }
  $text = [Text.Encoding]::UTF8.GetString($buf, 0, $read).TrimEnd()
  $cut = $text.LastIndexOf($nl)
  if ($cut -lt 0) { return $(if ($n -lt 262144) { $text } else { '' }) }
  return $text.Substring($cut + 1)
}

$now = Get-Date
function AgeOf([string]$file) {
  if (-not (Test-Path -LiteralPath $file)) { return -1 }
  return [int]($now - (Get-Item -LiteralPath $file).LastWriteTime).TotalSeconds
}

# Claude Code's sub-agents (Agent tool): <transcript without .jsonl>\subagents\agent-<id>.meta.json, which
# gains "finished":true when the sub-agent ends, beside its own agent-<id>.jsonl. Raw meta texts and
# how many seconds ago each one's jsonl was written.
function ClaudeHelpers([string]$transcript) {
  $dir = Join-Path ($transcript -replace '\.jsonl$', '') 'subagents'
  if (-not (Test-Path -LiteralPath $dir)) { return @() }
  $out = @()
  foreach ($f in (Get-ChildItem -LiteralPath $dir -File -Filter '*.meta.json')) {
    try { $meta = [IO.File]::ReadAllText($f.FullName) } catch { continue }
    $out += , @{ meta = $meta; age = (AgeOf ($f.FullName -replace '\.meta\.json$', '.jsonl')) }
  }
  return , $out
}

# Antigravity's sub-agents: brain\<id>\.system_generated\subagents\<sub id>.json (state stays ALIVE after
# the work is done), each with its own conversation in brain\<sub id>. The last line of a recently
# written one says whether it is still at work.
function AgyHelpers([string]$root, [string]$id) {
  $dir = Join-Path $root "brain\$id\.system_generated\subagents"
  if (-not (Test-Path -LiteralPath $dir)) { return @() }
  $out = @()
  foreach ($f in (Get-ChildItem -LiteralPath $dir -File -Filter '*.json')) {
    try { $info = [IO.File]::ReadAllText($f.FullName); $sub = ($info | ConvertFrom-Json).conversationId } catch { continue }
    $age = -1; $last = ''
    if ("$sub" -match '^[0-9a-f-]{36}$') {
      $log = Join-Path $root "brain\$sub\.system_generated\logs\transcript.jsonl"
      $age = AgeOf $log
      if ($age -ge 0 -and $age -lt 900) { try { $last = LastLine $log } catch { } }
    }
    $out += , @{ info = $info; age = $age; last = $last }
  }
  return , $out
}

function Claude($pids, [string]$title) {
  $sessions = @()
  foreach ($id in $pids) {
    $sf = Join-Path $home_ ".claude\sessions\$id.json"
    if (-not (Test-Path -LiteralPath $sf)) { continue }
    $session = [IO.File]::ReadAllText($sf) | ConvertFrom-Json
    if (-not (Alive $session ([int]$id))) { continue }
    $sessions += , $session
  }
  if (-not $sessions.Count) { $byTitle = ClaudeByTitle $title; if ($byTitle) { $sessions = @($byTitle) } }
  foreach ($session in $sessions) {
    $file = TranscriptOf $session
    if (-not $file) { continue }
    $size = (Get-Item -LiteralPath $file).Length
    # Compactions: only the bytes appended since the last poll; a new or shrunken file whole.
    $from = 0; $compacts = $null
    if ($seen.ContainsKey($file) -and $size -ge $seen[$file]) { $from = $seen[$file] }
    # A first scan of a multi-gigabyte transcript would hold up every agent's poll: no count (null).
    $tooBig = $from -eq 0 -and $size -gt $BIG_TRANSCRIPT
    if (-not $tooBig -and ($size -ne $from -or $from -eq 0)) { $compacts = Scan $file $from '"subtype":"compact_boundary"' 100000 $false }
    return @{ file = $file; size = $size; from = $from; compacts = $compacts; usage = (Tail $file '"usage"' 20); settings = (Settings); version = $session.version; tasks = (ClaudeTasks $session.sessionId); helpers = (ClaudeHelpers $file) }
  }
  return $null
}

function NormPath($p) { ("$p".TrimEnd('\', '/') -replace '/', '\').ToLowerInvariant() }

# Codex writes ~/.codex/sessions/<y>/<m>/<d>/rollout-<time>-<thread id>.jsonl; its first line says
# which folder it ran in. The newest rollout for the agent's folder (or its `resume <id>`) is it.
function Codex($t, $pids) {
  $proc = $pids | ForEach-Object { $table[[int]$_] } | Where-Object { $_ -and ($_.Name -match '^codex' -or $_.CommandLine -match '\bcodex\b') -and $_.CommandLine -notmatch 'app-server|daemon' } | Select-Object -First 1
  if (-not $proc) { return $null }
  $id = if ($proc.CommandLine -match '\bresume\s+([0-9a-f-]{36})\b') { $Matches[1] } else { $null }
  $root = Join-Path $home_ '.codex\sessions'
  if (-not (Test-Path -LiteralPath $root)) { return $null }
  $want = NormPath $t.cwd
  $files = Get-ChildItem -LiteralPath $root -Recurse -File -Filter 'rollout-*.jsonl' | Sort-Object LastWriteTime -Descending | Select-Object -First $CODEX_FILES
  foreach ($f in $files) {
    if ($id) { if ($f.Name -notlike "*$id*") { continue } }
    else {
      try {
        $fs = OpenShared $f.FullName
        try { $first = (New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)).ReadLine() } finally { $fs.Dispose() }
        $meta = $first | ConvertFrom-Json
      } catch { continue }   # one unreadable rollout: try the next
      if ((NormPath $meta.payload.cwd) -ne $want -or $meta.payload.source -notin 'cli', 'vscode') { continue }
    }
    return @{ usage = (Tail $f.FullName '"token_count"' 20) }
  }
  return $null
}

# Antigravity (agy) remembers each folder's last conversation in cache\last_conversations.json and,
# while a CLI has a conversation open, holds presence\<id>.lock. The folder's id, if its lock is held,
# is the agent's; its transcript.jsonl has one line per model call with the token counts.
# (Two agy in one folder share the folder's id: both show that conversation.)
function Agy($t) {
  $root = Join-Path $home_ '.gemini\antigravity-cli'
  $map = Join-Path $root 'cache\last_conversations.json'
  if (-not $t.cwd -or -not (Test-Path -LiteralPath $map)) { return $null }
  $want = NormPath $t.cwd
  $id = $null
  try {
    $j = [IO.File]::ReadAllText($map) | ConvertFrom-Json
    foreach ($prop in $j.PSObject.Properties) { if ((NormPath $prop.Name) -eq $want) { $id = "$($prop.Value)"; break } }
  } catch { return $null }
  if ($id -notmatch '^[0-9a-f-]{36}$') { return $null }
  # A lock nobody holds: that conversation was closed (a new one has no usage yet).
  $lock = Join-Path $root "presence\$id.lock"
  if (-not (Test-Path -LiteralPath $lock)) { return $null }
  $held = $false
  try { $fs = [IO.File]::Open($lock, 'Open', 'Read', 'None'); $fs.Dispose() } catch { $held = $true }
  if (-not $held) { return $null }
  $logs = Join-Path $root "brain\$id\.system_generated\logs"
  foreach ($name in 'transcript.jsonl', 'transcript_full.jsonl') {
    $file = Join-Path $logs $name
    if (-not (Test-Path -LiteralPath $file)) { continue }
    $usage = Tail $file '"input_tokens"' 3
    # Its task list: every update_steps call carries the whole list, so the last one is it.
    # The last user input says whether that list is from the request being worked on.
    if ($usage) { return @{ usage = $usage; steps = (Tail $file '"name":"update_steps"' 1); user = (Tail $file '"type":"USER_INPUT"' 1); helpers = (AgyHelpers $root $id) } }
  }
  return $null
}

$result = @{}
foreach ($t in $terminals) {
  try {
    $pids = if ($t.pid -gt 0 -and $table.ContainsKey($t.pid)) { Below $t.pid } else { @() }
    $r = switch ($t.key) { 'claude' { Claude $pids $t.title } 'codex' { Codex $t $pids } 'antigravity' { Agy $t } }
    if ($r) { $r.kind = $t.key; $result[$t.address] = $r }
  } catch { }   # one unreadable agent must not hide the others
}
$result | ConvertTo-Json -Compress -Depth 6
