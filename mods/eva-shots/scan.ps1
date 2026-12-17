# New image results in a Claude Code session, for Windows (PowerShell 5.1; keep this file ASCII).
# Same arguments and output as scan.sh, which explains them.
$ErrorActionPreference = 'Stop'
$utf8 = New-Object Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$out = $args[0]; $main = $args[1]; $off = [long]$args[2]; $subs = $args[3]
$known = @{}
for ($i = 4; $i -lt $args.Count; $i++) {
  $at = $args[$i].LastIndexOf('=')
  $known[$args[$i].Substring(0, $at)] = [long]$args[$i].Substring($at + 1)
}
$use = New-Object Text.RegularExpressions.Regex '"type":"tool_use","id":"[^"]*","name":"[^"]*"(,"input":\{"file_path":"([^"\\]|\\.)*")?'
$o = [StringComparison]::Ordinal
$text = New-Object Text.StringBuilder

function Take([string]$file, [int]$number, [long]$from, [int]$most) {
  $fs = New-Object IO.FileStream $file, 'Open', 'Read', 'ReadWrite, Delete', 1048576
  try {
    $size = $fs.Length
    if ($from -gt $size) { $from = 0 }
    if ($size -gt $from) {
      # A line still being written: look again next time.
      [void]$fs.Seek($size - 1, 'Begin')
      if ($fs.ReadByte() -ne 10) { return }
      [void]$fs.Seek($from, 'Begin')
      $sr = New-Object IO.StreamReader $fs, $utf8, $false, 1048576
      $web = New-Object 'Collections.Generic.Queue[string]'
      $rest = New-Object 'Collections.Generic.Queue[string]'
      while ($null -ne ($l = $sr.ReadLine())) {
        if ($l.IndexOf('"type":"tool_use"', $o) -ge 0) {
          foreach ($m in $use.Matches($l)) { [void]$text.Append("N`t").Append($m.Value).Append("`n") }
        }
        if ($l.IndexOf('"type":"image"', $o) -ge 0 -and $l.IndexOf('"tool_use_id"', $o) -ge 0 -and -not $l.StartsWith('{"type":"api-request-blob"', $o)) {
          $q = if ($l.IndexOf('Tab Context', $o) -ge 0) { , $web } else { , $rest }
          $q[0].Enqueue($l)
          if ($q[0].Count -gt $most) { [void]$q[0].Dequeue() }
        }
      }
      # Lines added while reading were read too, unless the last one is only half there.
      $end = $fs.Position
      [void]$fs.Seek($end - 1, 'Begin')
      if ($fs.ReadByte() -eq 10) { $size = $end }
      foreach ($sort in @(@('w', $web), @('x', $rest))) {
        $k = 0
        foreach ($l in $sort[1]) { [IO.File]::WriteAllText((Join-Path $out ('{0}-{1}{2:d3}' -f $number, $sort[0], $k)), $l, $utf8); $k++ }
      }
    }
    [void]$text.Append("S`t$size`t$file`n")
  } finally { $fs.Dispose() }
}

Take $main 0 $off 20
if (Test-Path -LiteralPath $subs) {
  $n = 0
  foreach ($f in (Get-ChildItem -LiteralPath $subs -File -Filter '*.jsonl' | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 8)) {
    $n++
    if ($known.ContainsKey($f.FullName)) { Take $f.FullName $n $known[$f.FullName] 20 } else { Take $f.FullName $n 0 3 }
  }
}
[Console]::Out.Write($text.ToString())
