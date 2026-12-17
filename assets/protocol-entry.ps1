# dsh-desktop-notify protocol entry v1
# Stable protocol activation boundary. It reads only validated lease identities,
# writes at most one bounded intent, and never loads code from the plugin package.
param(
  [Parameter(Position = 0)]
  [AllowEmptyString()]
  [string]$Uri = ''
)

$ErrorActionPreference = 'Stop'

try {
  if ($Uri.Length -eq 0 -or $Uri.Length -gt 2048 -or $Uri.IndexOfAny([char[]]"`r`n`0") -ge 0) { exit 2 }
  $match = [regex]::Match($Uri, '^dshnotify:\?token=([0-9a-fA-F.-]{73})&decision=([A-Za-z0-9_-]{1,64})$')
  if (-not $match.Success) { exit 3 }
  $parts = $match.Groups[1].Value.Split('.')
  if ($parts.Length -ne 2) { exit 4 }
  $activation = [guid]::Empty
  $token = [guid]::Empty
  if (-not [guid]::TryParse($parts[0], [ref]$activation) -or -not [guid]::TryParse($parts[1], [ref]$token)) { exit 5 }
  $decision = $match.Groups[2].Value

  $root = $PSScriptRoot
  $rootInfo = Get-Item -LiteralPath $root -Force
  if (($rootInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 6 }
  $leases = Join-Path $root 'generations'
  $leaseInfo = Get-Item -LiteralPath $leases -Force -ErrorAction Stop
  if (($leaseInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or -not $leaseInfo.PSIsContainer) { exit 7 }

  $winner = ''
  # A live owner replaces its heartbeat by rename. Windows can briefly expose
  # neither name to a concurrent reader, so retry only that transient miss.
  for ($attempt = 0; $attempt -lt 3 -and $winner.Length -eq 0; $attempt++) {
    if ($attempt -gt 0) { Start-Sleep -Milliseconds 15 }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $bestClaim = [double]::MaxValue
    foreach ($file in @(Get-ChildItem -LiteralPath $leases -File -ErrorAction SilentlyContinue)) {
      if ($file.Name -notmatch '^([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$') { continue }
      $name = $Matches[1]
      if ($file.Length -gt 1024 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
      try { $beat = [IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json } catch { continue }
      if ($null -eq $beat -or $beat.version -ne 1 -or [string]$beat.generation -ine $name) { continue }
      $expires = 0.0
      if (-not [double]::TryParse([string]$beat.expiresAt, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$expires)) { continue }
      $pidValue = 0
      if (-not [int]::TryParse([string]$beat.pid, [ref]$pidValue) -or $pidValue -le 0) { continue }
      if ($expires -le $now -or $expires -gt ($now + 86400000)) { continue }
      $claimed = 0.0
      if ($null -ne $beat.claimedAt) {
        if (-not [double]::TryParse([string]$beat.claimedAt, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$claimed)) { continue }
        if ($claimed -lt 0 -or $claimed -gt ($now + 60000)) { continue }
      }
      # First admitted claimant keeps ownership across heartbeats. A newly
      # started process cannot steal routing merely by drawing a smaller UUID.
      if ($claimed -lt $bestClaim -or ($claimed -eq $bestClaim -and ($winner.Length -eq 0 -or [string]::CompareOrdinal($name, $winner) -lt 0))) {
        $winner = $name
        $bestClaim = $claimed
      }
    }
  }
  $activationText = $activation.ToString('D')
  if ($winner.Length -eq 0 -or $winner -ine $activationText) { exit 8 }

  $inbox = Join-Path (Join-Path $root 'inbox') $winner
  $inboxInfo = Get-Item -LiteralPath $inbox -Force -ErrorAction Stop
  if (-not $inboxInfo.PSIsContainer -or ($inboxInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 9 }

  # CreateNew makes the intent one indivisible file; no overwrite or append race.
  $id = [guid]::NewGuid().ToString('N')
  $file = Join-Path $inbox ($winner + '-' + $decision + '-' + $id + '.json')
  $json = '{"version":1,"generation":"' + $winner.ToLowerInvariant() + '","token":"' + $token.ToString('D').ToLowerInvariant() + '","action":"' + $decision + '"}'
  $stream = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try {
    $writer = New-Object IO.StreamWriter($stream, (New-Object Text.UTF8Encoding($false)))
    try { $writer.Write($json) } finally { $writer.Dispose() }
  } finally {
    $stream.Dispose()
  }
} catch {
  exit 10
}

# Focusing the already-installed Harness is best effort and uses no URI data.
try { Start-Process -FilePath 'dsh://open' -ErrorAction SilentlyContinue | Out-Null } catch { }
exit 0
