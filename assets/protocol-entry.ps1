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
  $match = [regex]::Match($Uri, '^dshnotify:\?token=([0-9a-fA-F.-]{73})(?:&decision=([A-Za-z0-9_-]{1,64})(?:&focus=0)?|&noop=1)$')
  if (-not $match.Success) { exit 3 }
  # Body clicks ask only for dismissal. Return before reading directories or
  # writing an intent, and never launch the app or consume a pending approval.
  if (-not $match.Groups[2].Success) { exit 0 }
  $parts = $match.Groups[1].Value.Split('.')
  if ($parts.Length -ne 2) { exit 4 }
  $activation = [guid]::Empty
  $token = [guid]::Empty
  if (-not [guid]::TryParse($parts[0], [ref]$activation) -or -not [guid]::TryParse($parts[1], [ref]$token)) { exit 5 }
  $decision = $match.Groups[2].Value
  $suppressFocus = $Uri.EndsWith('&focus=0', [StringComparison]::Ordinal)

  $root = $PSScriptRoot
  $rootInfo = Get-Item -LiteralPath $root -Force
  if (($rootInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 6 }
  $leases = Join-Path $root 'generations'
  $leaseInfo = Get-Item -LiteralPath $leases -Force -ErrorAction Stop
  if (($leaseInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or -not $leaseInfo.PSIsContainer) { exit 7 }
  $ownerFile = Join-Path $root 'owner.json'

  $winner = ''
  # The broker writes one authoritative owner record while holding its registry
  # lock. Heartbeats only advertise that owner's liveness; they never elect it.
  for ($attempt = 0; $attempt -lt 3 -and $winner.Length -eq 0; $attempt++) {
    if ($attempt -gt 0) { Start-Sleep -Milliseconds 20 }
    $ownerInfo = Get-Item -LiteralPath $ownerFile -Force -ErrorAction SilentlyContinue
    if ($null -eq $ownerInfo -or $ownerInfo.PSIsContainer -or $ownerInfo.Length -gt 1024 -or ($ownerInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
    try { $owner = [IO.File]::ReadAllText($ownerFile) | ConvertFrom-Json } catch { continue }
    if ($null -eq $owner -or [string]$owner.schema -cne 'dsh-desktop-notify.owner.v1' -or [string]$owner.generation -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$') { continue }
    $ownerGeneration = [guid]::Parse([string]$owner.generation).ToString('D')
    $ownerPid = 0
    if (-not [int]::TryParse([string]$owner.pid, [ref]$ownerPid) -or $ownerPid -le 0) { continue }
    $beatFile = Join-Path $leases ($ownerGeneration + '.json')
    $file = Get-Item -LiteralPath $beatFile -Force -ErrorAction SilentlyContinue
    if ($null -eq $file -or $file.PSIsContainer -or $file.Length -gt 1024 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
    try { $beat = [IO.File]::ReadAllText($beatFile) | ConvertFrom-Json } catch { continue }
    if ($null -eq $beat -or $beat.version -ne 1 -or [string]$beat.generation -ine $ownerGeneration) { continue }
    $expires = 0.0
    if (-not [double]::TryParse([string]$beat.expiresAt, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$expires)) { continue }
    $pidValue = 0
    if (-not [int]::TryParse([string]$beat.pid, [ref]$pidValue) -or $pidValue -ne $ownerPid) { continue }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($expires -le $now -or $expires -gt ($now + 86400000)) { continue }
    $winner = $ownerGeneration
  }
  $activationText = $activation.ToString('D')
  if ($winner.Length -eq 0) { exit 10 }
  if ($winner -ine $activationText) { exit 8 }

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
if (-not $suppressFocus) {
  try { Start-Process -FilePath 'dsh://open' -ErrorAction SilentlyContinue | Out-Null } catch { }
}
exit 0
