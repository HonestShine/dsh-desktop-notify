param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('register', 'unregister', 'status', 'cleanup', 'snapshot', 'remove-snapshot', 'restore-snapshot')]
  [string]$Action,
  [Parameter(Mandatory = $true)]
  [string]$StateRoot,
  [Parameter(Mandatory = $true)]
  [string]$EntrySource,
  [string]$Generation = '',
  [string]$RegistryPath = 'Software\Classes\dshnotify',
  [string]$ExpectedHash = '',
  [string]$SnapshotFile = '',
  [int]$OwnerPid = 0,
  [int]$LeaseMs = 6000
)

$ErrorActionPreference = 'Stop'
$schema = 'dsh-desktop-notify.protocol.v1'
$marker = '# dsh-desktop-notify protocol entry v1'
$launcherMarker = "' dsh-desktop-notify protocol launcher v1"
$legacyLauncherHashes = @('2b3fa8c826f7623603dfa9390743fdb47ce9ab3b36f4ce7115456d28448d754d')
$legacyEntryHashes = @(
  '44999459b1b4ad3613e5d830960ac8c743f598e634b38dc031364c33c7486930',
  '53cfe86269766661681f9dacb1b6d062d463f5c3098a8e23a2e15f2d1b415001'
)
$ownerSchema = 'dsh-desktop-notify.owner.v1'
$result = [ordered]@{ ok = $false; removed = $false; state = 'failed'; reason = '' }
$lock = $null

function Emit-Result {
  $result | ConvertTo-Json -Compress
}

function Same-Set([object[]]$left, [object[]]$right) {
  $a = @($left | ForEach-Object { [string]$_ } | Sort-Object -CaseSensitive)
  $b = @($right | ForEach-Object { [string]$_ } | Sort-Object -CaseSensitive)
  if ($a.Count -ne $b.Count) { return $false }
  for ($i = 0; $i -lt $a.Count; $i++) {
    if ($a[$i] -cne $b[$i]) { return $false }
  }
  return $true
}

function Value-Names($key) {
  return @($key.GetValueNames() | ForEach-Object {
    if ([string]::IsNullOrEmpty($_)) { '@' } else { $_ }
  })
}

function Subkey-Names($key) {
  return @($key.GetSubKeyNames() | Sort-Object -CaseSensitive)
}

function Is-OwnedFile([string]$file, [string]$expectedMarker) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { return $false }
  $text = [IO.File]::ReadAllText($file)
  return $text.StartsWith($expectedMarker, [StringComparison]::Ordinal)
}

function Is-OwnedEntry([string]$file) {
  return Is-OwnedFile $file $marker
}

function Same-Bytes([byte[]]$left, [byte[]]$right) {
  if ($left.Length -ne $right.Length) { return $false }
  for ($i = 0; $i -lt $left.Length; $i++) { if ($left[$i] -ne $right[$i]) { return $false } }
  return $true
}

function Same-OwnedText([byte[]]$left, [byte[]]$right) {
  $normalize = { param([byte[]]$value) [Text.Encoding]::UTF8.GetString($value).Replace("`r`n", "`n").Replace("`r", "`n") }
  return ((& $normalize $left) -ceq (& $normalize $right))
}

function Test-OwnedProtocolBytes([byte[]]$actual, [byte[]]$expected, [object[]]$legacy) {
  if (Same-Bytes $actual $expected) { return $true }
  if ($legacy -contains (Get-BytesSha256 $actual)) { return $true }
  return Same-OwnedText $actual $expected
}

function Get-BytesSha256([byte[]]$bytes) {
  $hash = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant() }
  finally { $hash.Dispose() }
}

function Get-OwnerRecordSnapshot {
  $path = Join-Path $StateRoot 'owner.json'
  if (-not [IO.File]::Exists($path)) { return '' }
  $item = Get-Item -LiteralPath $path -Force
  if ($item.PSIsContainer -or $item.Length -gt 1024 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'protocol owner record is not a regular bounded file' }
  return [Convert]::ToBase64String([IO.File]::ReadAllBytes($path))
}

function Restore-OwnerRecord([string]$snapshot) {
  $path = Join-Path $StateRoot 'owner.json'
  if ($snapshot.Length -eq 0) {
    if (-not [IO.File]::Exists($path)) { return }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'protocol owner record is not a regular file' }
    [IO.File]::Delete($path)
    return
  }
  $bytes = [Convert]::FromBase64String($snapshot)
  $temp = Join-Path $StateRoot ('.owner.' + [guid]::NewGuid().ToString('N') + '.tmp')
  $backup = Join-Path $StateRoot ('.owner.' + [guid]::NewGuid().ToString('N') + '.bak')
  try {
    [IO.File]::WriteAllBytes($temp, $bytes)
    if ([IO.File]::Exists($path)) { [IO.File]::Replace($temp, $path, $backup) } else { [IO.File]::Move($temp, $path) }
  } finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
  }
}

function Write-OwnerRecord {
  $path = Join-Path $StateRoot 'owner.json'
  if ([IO.File]::Exists($path)) {
    $item = Get-Item -LiteralPath $path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'protocol owner record is not a regular file' }
  }
  $json = ([ordered]@{ schema = $ownerSchema; generation = $Generation.ToLowerInvariant(); pid = $OwnerPid } | ConvertTo-Json -Compress)
  $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($json)
  $temp = Join-Path $StateRoot ('.owner.' + [guid]::NewGuid().ToString('N') + '.tmp')
  $backup = Join-Path $StateRoot ('.owner.' + [guid]::NewGuid().ToString('N') + '.bak')
  try {
    [IO.File]::WriteAllBytes($temp, $bytes)
    if ([IO.File]::Exists($path)) { [IO.File]::Replace($temp, $path, $backup) } else { [IO.File]::Move($temp, $path) }
  } finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
  }
}

function Remove-OwnerRecord([string]$OnlyGeneration = '') {
  $path = Join-Path $StateRoot 'owner.json'
  if (-not [IO.File]::Exists($path)) { return }
  $item = Get-Item -LiteralPath $path -Force
  if ($item.PSIsContainer -or $item.Length -gt 1024 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'protocol owner record is not a regular bounded file' }
  if ($OnlyGeneration.Length -gt 0) {
    try { $record = [IO.File]::ReadAllText($path) | ConvertFrom-Json } catch { return }
    if ($null -eq $record -or [string]$record.schema -cne $ownerSchema -or [string]$record.generation -ine $OnlyGeneration) { return }
  }
  [IO.File]::Delete($path)
}

function Write-OwnerHeartbeat {
  $target = Join-Path (Join-Path $StateRoot 'generations') ($Generation.ToLowerInvariant() + '.json')
  if ([IO.File]::Exists($target)) {
    $item = Get-Item -LiteralPath $target -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'protocol heartbeat is not a regular file' }
  }
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $json = ([ordered]@{ version = 1; generation = $Generation.ToLowerInvariant(); pid = $OwnerPid; claimedAt = $now; expiresAt = $now + $LeaseMs } | ConvertTo-Json -Compress)
  $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($json)
  $temp = Join-Path (Join-Path $StateRoot 'generations') ('.heartbeat.' + [guid]::NewGuid().ToString('N') + '.tmp')
  $backup = $temp + '.bak'
  try {
    [IO.File]::WriteAllBytes($temp, $bytes)
    for ($attempt = 0; ; $attempt++) {
      try {
        if ([IO.File]::Exists($target)) { [IO.File]::Replace($temp, $target, $backup) } else { [IO.File]::Move($temp, $target) }
        break
      } catch [IO.IOException] {
        if ($attempt -ge 2) { throw }
        Start-Sleep -Milliseconds 20
      }
    }
  } finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
  }
}

# Installs the GUI launcher, migrating only the exact bytes of the previously
# released launcher. Returns an undo record; any other existing launcher is foreign.
function Deploy-Launcher {
  $source = Join-Path (Split-Path -Parent $EntrySource) 'protocol-launcher.vbs'
  if (-not [IO.File]::Exists($source)) { throw 'protocol launcher source is missing' }
  if (-not (Is-OwnedFile $source $launcherMarker)) { throw 'protocol launcher source has no ownership marker' }
  $target = Join-Path $StateRoot 'protocol-launcher.vbs'
  $bytes = [IO.File]::ReadAllBytes($source)
  $change = [pscustomobject]@{ State = 'unchanged'; Previous = $null }
  if ($bytes.Length -lt $launcherMarker.Length -or $bytes.Length -gt 16384) { throw 'protocol launcher source has an invalid size' }
  if ([IO.File]::Exists($target)) {
    $item = Get-Item -LiteralPath $target -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'reparse points are not allowed in protocol state' }
    if (-not (Is-OwnedFile $target $launcherMarker)) { throw 'foreign file occupies the stable protocol launcher' }
    $old = [IO.File]::ReadAllBytes($target)
    if (Same-Bytes $old $bytes) { return $change }
    if ($legacyLauncherHashes -notcontains (Get-BytesSha256 $old)) { throw 'modified protocol launcher is not overwritten' }
    $temp = Join-Path $StateRoot ('.launcher.' + [guid]::NewGuid().ToString('N') + '.tmp')
    $backup = Join-Path $StateRoot ('.launcher.' + [guid]::NewGuid().ToString('N') + '.bak')
    try {
      [IO.File]::WriteAllBytes($temp, $bytes)
      [IO.File]::Replace($temp, $target, $backup)
      $change.State = 'upgraded'
      $change.Previous = $old
      return $change
    } finally {
      if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
      if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
    }
  }
  $temp = Join-Path $StateRoot ('.launcher.' + [guid]::NewGuid().ToString('N') + '.tmp')
  try {
    [IO.File]::WriteAllBytes($temp, $bytes)
    [IO.File]::Move($temp, $target)
    $change.State = 'created'
    return $change
  } finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
  }
}

function Restore-LauncherChange([object]$change) {
  if ($null -eq $change -or $change.State -eq 'unchanged') { return }
  $source = Join-Path (Split-Path -Parent $EntrySource) 'protocol-launcher.vbs'
  $target = Join-Path $StateRoot 'protocol-launcher.vbs'
  try {
    if (-not [IO.File]::Exists($target)) { return }
    $item = Get-Item -LiteralPath $target -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return }
    $installed = [IO.File]::ReadAllBytes($target)
    if (-not (Same-Bytes $installed ([IO.File]::ReadAllBytes($source)))) { return }
    if ($change.State -eq 'created') {
      [IO.File]::Delete($target)
    } elseif ($change.State -eq 'upgraded') {
      $temp = Join-Path $StateRoot ('.launcher.' + [guid]::NewGuid().ToString('N') + '.tmp')
      $backup = Join-Path $StateRoot ('.launcher.' + [guid]::NewGuid().ToString('N') + '.bak')
      try {
        [IO.File]::WriteAllBytes($temp, [byte[]]$change.Previous)
        [IO.File]::Replace($temp, $target, $backup)
      } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
        if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
      }
    }
  } catch { }
}

function Deploy-Entry {
  if (-not [IO.File]::Exists($EntrySource)) { throw 'protocol entry source is missing' }
  if (-not (Is-OwnedEntry $EntrySource)) { throw 'protocol entry source has no ownership marker' }
  foreach ($p in @($StateRoot, (Join-Path $StateRoot 'inbox'), (Join-Path $StateRoot 'generations'))) {
    if (-not (Test-Path -LiteralPath $p -PathType Container)) { throw 'protocol state directory is missing' }
    $item = Get-Item -LiteralPath $p -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'reparse points are not allowed in protocol state' }
  }
  $entry = Join-Path $StateRoot 'protocol-entry.ps1'
  if ([IO.File]::Exists($entry)) {
    $item = Get-Item -LiteralPath $entry -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'reparse points are not allowed in protocol state' }
    if (-not (Is-OwnedEntry $entry)) { throw 'foreign file occupies the stable protocol entry' }
  }
  $bytes = [IO.File]::ReadAllBytes($EntrySource)
  $changed = $true
  if ([IO.File]::Exists($entry)) {
    $old = [IO.File]::ReadAllBytes($entry)
    $changed = -not (Same-Bytes $old $bytes)
  }
  if (-not $changed) { return }
  $temp = Join-Path $StateRoot ('.entry.' + [guid]::NewGuid().ToString('N') + '.tmp')
  $backup = Join-Path $StateRoot ('.entry.' + [guid]::NewGuid().ToString('N') + '.bak')
  try {
    [IO.File]::WriteAllBytes($temp, $bytes)
    if ([IO.File]::Exists($entry)) {
      # Windows PowerShell 5.1 turns a $null backup path into an empty string.
      [IO.File]::Replace($temp, $entry, $backup)
    } else {
      [IO.File]::Move($temp, $entry)
    }
  } finally {
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    if ([IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
  }
}

function Test-LegacyCommand([string]$Command) {
  if ($Command.Length -gt 2048) { return $false }
  $pattern = '^"([A-Za-z]:\\[^"\r\n]+)" //B //Nologo "([A-Za-z]:\\[^"\r\n]+\\assets\\activate\.vbs)" "([A-Za-z]:\\[^"\r\n]+\\dsh-desktop-notify\\actions)" "%1"$'
  $match = [regex]::Match($Command, $pattern, [Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if (-not $match.Success) { return $false }
  $expectedWscript = [IO.Path]::Combine([string]$env:SystemRoot, 'System32', 'wscript.exe')
  $expectedActions = [IO.Path]::Combine([string]$env:LOCALAPPDATA, 'dsh-desktop-notify', 'actions')
  return [string]::Equals($match.Groups[1].Value, $expectedWscript, [StringComparison]::OrdinalIgnoreCase) -and
    [string]::Equals($match.Groups[3].Value, $expectedActions, [StringComparison]::OrdinalIgnoreCase)
}

function Inspect {
  $root = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($RegistryPath, $false)
  if ($null -eq $root) { return @{ state = 'absent' } }
  try {
    $modern = Same-Set (Value-Names $root) @('@', 'DSHNotifyOwnership', 'URL Protocol')
    $legacy = Same-Set (Value-Names $root) @('@', 'Owner', 'URL Protocol')
    if (-not $modern -and -not $legacy) { return @{ state = 'conflict' } }
    if (-not (Same-Set (Subkey-Names $root) @('shell'))) { return @{ state = 'conflict' } }
    $shell = $root.OpenSubKey('shell', $false)
    if ($null -eq $shell -or (Value-Names $shell).Count -ne 0 -or -not (Same-Set (Subkey-Names $shell) @('open'))) { return @{ state = 'conflict' } }
    $open = $shell.OpenSubKey('open', $false)
    if ($null -eq $open -or (Value-Names $open).Count -ne 0 -or -not (Same-Set (Subkey-Names $open) @('command'))) { return @{ state = 'conflict' } }
    $command = $open.OpenSubKey('command', $false)
    if ($null -eq $command -or -not (Same-Set (Value-Names $command) @('@')) -or (Subkey-Names $command).Count -ne 0) { return @{ state = 'conflict' } }
    $options = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames
    if ($root.GetValueKind('') -ne [Microsoft.Win32.RegistryValueKind]::String -or
        $root.GetValue('', $null, $options) -cne 'URL:DSH Notification Actions' -or
        $root.GetValue('URL Protocol', $null, $options) -cne '' -or
        $command.GetValueKind('') -ne [Microsoft.Win32.RegistryValueKind]::String) { return @{ state = 'conflict' } }
    $installed = [string]$command.GetValue('', $null, $options)
    if ($legacy) {
      $owner = $root.GetValue('Owner', $null, $options)
      if ($owner -isnot [string] -or $owner -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' -or
          -not (Test-LegacyCommand $installed)) { return @{ state = 'conflict' } }
      return @{ state = 'legacy'; command = $installed; generation = $owner }
    }
    $raw = $root.GetValue('DSHNotifyOwnership', $null, $options)
    if ($raw -isnot [string] -or $raw.Length -gt 2048) { return @{ state = 'conflict' } }
    try { $meta = $raw | ConvertFrom-Json } catch { return @{ state = 'conflict' } }
    if ($null -eq $meta -or $meta.schema -cne $schema -or $meta.command -isnot [string]) { return @{ state = 'conflict' } }
    if ([string]$meta.generation -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$') { return @{ state = 'conflict' } }
    if ($installed -cne $meta.command) { return @{ state = 'conflict' } }
    if ($installed -ine $desiredCommand -and $installed -ine $previousCommand) { return @{ state = 'conflict' } }
    return @{ state = 'owned'; command = $installed; generation = [string]$meta.generation; metadata = $meta; rawMetadata = $raw }
  } finally {
    if ($null -ne $command) { $command.Close() }
    if ($null -ne $open) { $open.Close() }
    if ($null -ne $shell) { $shell.Close() }
    $root.Close()
  }
}

function Remove-Owned {
  $configuration = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($RegistryPath, $true)
  if ($null -eq $configuration) { return }
  try {
    foreach ($value in @('DSHNotifyOwnership', 'URL Protocol', '')) {
      if ($configuration.GetValueNames() -contains $value) { $configuration.DeleteValue($value, $false) }
    }
    $shell = $configuration.OpenSubKey('shell', $true)
    $open = $shell.OpenSubKey('open', $true)
    $command = $open.OpenSubKey('command', $true)
    $command.DeleteValue('', $false)
    $command.Close()
    $open.DeleteSubKey('command', $false)
    $open.Close()
    $shell.DeleteSubKey('open', $false)
    $shell.Close()
    $configuration.DeleteSubKey('shell', $false)
  } finally {
    $configuration.Close()
  }
  $parentPath = $RegistryPath.Substring(0, $RegistryPath.LastIndexOf('\'))
  $leaf = $RegistryPath.Substring($RegistryPath.LastIndexOf('\') + 1)
  $parent = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($parentPath, $true)
  if ($null -ne $parent) {
    try { $parent.DeleteSubKey($leaf, $false) } finally { $parent.Close() }
  }
}

function Read-SnapshotNode($key, [string]$relative) {
  $values = @()
  foreach ($name in @($key.GetValueNames() | Sort-Object -CaseSensitive)) {
    if ([string]$key.GetValueKind($name) -cne 'String') { throw 'protocol snapshot only accepts string registry values' }
    $values += [ordered]@{ name = [string]$name; kind = 'String'; value = [string]$key.GetValue($name, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
  }
  $children = @()
  foreach ($childName in @($key.GetSubKeyNames() | Sort-Object -CaseSensitive)) {
    $child = $key.OpenSubKey($childName, $false)
    if ($null -eq $child) { throw 'protocol registry changed during snapshot' }
    try { $children += [ordered]@{ name = [string]$childName; node = (Read-SnapshotNode $child ([string]$childName)) } }
    finally { $child.Close() }
  }
  return [ordered]@{ relative = $relative; values = @($values); children = @($children) }
}

function Get-SnapshotText {
  $root = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($RegistryPath, $false)
  if ($null -eq $root) { return '' }
  try {
    $snapshot = [ordered]@{ version = 1; path = $RegistryPath; tree = (Read-SnapshotNode $root '') }
    return ($snapshot | ConvertTo-Json -Depth 16 -Compress)
  } finally { $root.Close() }
}

function Get-Sha256([string]$text) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text)))).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}

function Write-SnapshotNode($key, $node) {
  foreach ($item in @($node.values)) {
    if ($item.kind -cne 'String' -or ([string]$item.name).Length -gt 255) { throw 'unsupported snapshot value' }
    $key.SetValue([string]$item.name, [string]$item.value, [Microsoft.Win32.RegistryValueKind]::String)
  }
  foreach ($child in @($node.children)) {
    $name = [string]$child.name
    if ($name.Length -eq 0 -or $name.IndexOfAny([char[]]'\/') -ge 0) { throw 'invalid snapshot child name' }
    $next = $key.CreateSubKey($name)
    if ($null -eq $next) { throw 'could not create snapshot registry node' }
    try { Write-SnapshotNode $next $child.node } finally { $next.Close() }
  }
}

function Active-Heartbeat([string]$Only = '') {
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $dir = Join-Path $StateRoot 'generations'
  foreach ($file in @(Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue)) {
    if ($file.Name -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$') { continue }
    if ($Only.Length -gt 0 -and $file.BaseName -ine $Only) { continue }
    if ($file.Length -gt 1024 -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
    try { $beat = [IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json } catch { continue }
    $pidValue = 0
    if (-not [int]::TryParse([string]$beat.pid, [ref]$pidValue) -or $pidValue -le 0) { continue }
    if ($beat.version -eq 1 -and $beat.generation -ieq $file.BaseName -and [double]$beat.expiresAt -gt $now -and [double]$beat.expiresAt -le ($now + 86400000)) { return $true }
  }
  return $false
}

function Remove-StaleRuntimeArtifacts([string]$KeepGeneration) {
  $removed = @()
  $generations = Join-Path $StateRoot 'generations'
  $inboxRoot = Join-Path $StateRoot 'inbox'
  $ownerGeneration = ''
  $ownerPath = Join-Path $StateRoot 'owner.json'
  if ([IO.File]::Exists($ownerPath)) {
    $ownerItem = Get-Item -LiteralPath $ownerPath -Force
    if (-not $ownerItem.PSIsContainer -and $ownerItem.Length -le 1024 -and ($ownerItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
      try {
        $ownerRecord = [IO.File]::ReadAllText($ownerPath) | ConvertFrom-Json
        $recordSchema = [string]$ownerRecord.schema
        $recordGeneration = [string]$ownerRecord.generation
        if ($null -ne $ownerRecord -and $recordSchema -ceq $ownerSchema -and
            $recordGeneration -match '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$') {
          $ownerGeneration = $recordGeneration.ToLowerInvariant()
        }
      } catch { }
    }
  }
  $expired = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
  foreach ($file in @(Get-ChildItem -LiteralPath $generations -File -Force -ErrorAction SilentlyContinue)) {
    if ($file.Name -notmatch '\.json$' -or $file.Name -ieq ($KeepGeneration + '.json')) { continue }
    if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
    $isNamedGeneration = $file.Name -match '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$'
    try {
      [IO.File]::Delete($file.FullName)
      if ($isNamedGeneration) { [void]$expired.Add($file.BaseName) }
      $removed += $file.BaseName
    } catch { }
  }
  # An interrupted unregister can remove the runtime ticket before deleting
  # the generation directory. The validated former owner names that stale tree.
  if ($ownerGeneration.Length -gt 0 -and -not $expired.Contains($ownerGeneration) -and
      -not [IO.File]::Exists((Join-Path $generations ($ownerGeneration + '.json')))) {
    [void]$expired.Add($ownerGeneration)
  }
  if ([IO.Directory]::Exists($inboxRoot)) {
    $inboxItem = Get-Item -LiteralPath $inboxRoot -Force
    if (($inboxItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
      $old = [DateTime]::UtcNow.AddMinutes(-5)
      foreach ($directory in @(Get-ChildItem -LiteralPath $inboxRoot -Directory -Force -ErrorAction SilentlyContinue)) {
        if ($directory.Name -notmatch '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') { continue }
        if ($directory.Name -ieq $KeepGeneration) { continue }
        if (($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
        # Active-Heartbeat already rejected every live generation. A directory
        # without its heartbeat is therefore orphaned (for example a new JS
        # coordinator pruned the expired file just before this transaction).
        $beat = Join-Path $generations ($directory.Name + '.json')
        $stale = $expired.Contains($directory.Name) -or -not [IO.File]::Exists($beat)
        if (-not $stale -and $directory.LastWriteTimeUtc -lt $old) { $stale = $true }
        if (-not $stale) { continue }
        try {
          [IO.Directory]::Delete($directory.FullName, $true)
          $removed += ('inbox/' + $directory.Name)
        } catch { }
      }
    }
  }
  # Atomic writers can leave only bounded private temp/backup names after a
  # sudden power loss. Never follow links or remove arbitrary files.
  foreach ($directory in @($StateRoot, $generations)) {
    foreach ($file in @(Get-ChildItem -LiteralPath $directory -File -Force -ErrorAction SilentlyContinue)) {
      if ($file.Name -notmatch '^\.(owner|heartbeat|entry|launcher)\.[0-9a-fA-F]{32}\.(tmp|bak)$' -and
          $file.Name -notmatch '^[0-9a-fA-F-]{36}\.json\.[0-9a-fA-F-]{36}\.tmp$') { continue }
      if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
      try {
        [IO.File]::Delete($file.FullName)
        $removed += ('temp/' + $file.Name)
      } catch { }
    }
  }
  return $removed
}

try {
  if ($RegistryPath -notmatch '^Software\\[A-Za-z0-9_.-]+(?:\\[A-Za-z0-9_.-]+)*$') { throw 'invalid registry path' }
  if (-not [IO.Path]::IsPathRooted($StateRoot) -or -not [IO.Path]::IsPathRooted($EntrySource)) { throw 'paths must be absolute' }
  if (-not [IO.Directory]::Exists($StateRoot)) { throw 'protocol state root is missing' }
  foreach ($p in @($StateRoot, $EntrySource)) {
    if ($p.IndexOfAny([char[]]"`"'%`r`n`0") -ge 0) { throw 'unsafe character in protocol path' }
  }
  if ((Get-Item -LiteralPath $StateRoot -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'reparse root is not allowed' }

  # A named-by-file Windows mutex: FileShare.None is released by the kernel on crash.
  $lockPath = Join-Path $StateRoot 'registry.lock'
  $deadline = [DateTime]::UtcNow.AddSeconds(8)
  while ($true) {
    try {
      $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
      break
    } catch [IO.IOException] {
      if ([DateTime]::UtcNow -ge $deadline) { throw 'protocol transaction lock timed out' }
      Start-Sleep -Milliseconds 30
    }
  }

  $pshomeExe = Join-Path $PSHOME 'powershell.exe'
  $entryPath = Join-Path $StateRoot 'protocol-entry.ps1'
  $wscriptExe = Join-Path ([string]$env:SystemRoot) 'System32\wscript.exe'
  $launcherPath = Join-Path $StateRoot 'protocol-launcher.vbs'
  if (-not [IO.File]::Exists($wscriptExe)) { throw 'system Windows Script Host path is missing' }
  # The previous official command is admitted only for exact match, in-place
  # migration and removal; it is never written for a new registration.
  $previousCommand = '"' + $pshomeExe + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $entryPath + '" "%1"'
  $desiredCommand = '"' + $wscriptExe + '" //B //Nologo "' + $launcherPath + '" "%1"'
  $view = Inspect
  if ($Action -eq 'snapshot') {
    $text = Get-SnapshotText
    $result.ok = $true
    $result.state = $view.state
    if ($view.state -eq 'owned' -or $view.state -eq 'legacy') {
      $result.command = [string]$view.command
      $result.generation = [string]$view.generation
      $result.active = [bool](Active-Heartbeat ([string]$view.generation))
    }
    if ($text.Length -gt 0) {
      $result.hash = Get-Sha256 $text
      $result.snapshotBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))
    } else { $result.hash = '' }
    Emit-Result
    exit 0
  }
  if ($Action -eq 'remove-snapshot' -or $Action -eq 'restore-snapshot') {
    if ($ExpectedHash -notmatch '^[0-9a-f]{64}$') { throw 'invalid expected snapshot hash' }
    if ($Action -eq 'remove-snapshot') {
      $text = Get-SnapshotText
      if ($view.state -eq 'absent') { $result.ok = $true; $result.state = 'absent'; $result.reason = 'not-registered'; Emit-Result; exit 0 }
      if ($view.state -notin @('legacy', 'owned') -or $text.Length -eq 0 -or (Get-Sha256 $text) -cne $ExpectedHash) {
        $result.state = 'conflict'; $result.reason = 'snapshot-mismatch-or-unknown-topology'; Emit-Result; exit 0
      }
      Remove-Owned
      Remove-OwnerRecord
      if ((Inspect).state -ne 'absent') { $result.state = 'failed'; $result.reason = 'snapshot-removal-not-confirmed'; Emit-Result; exit 1 }
      $result.ok = $true; $result.removed = $true; $result.state = 'absent'
      Emit-Result
      exit 0
    }
    if ($view.state -ne 'absent') { $result.state = 'conflict'; $result.reason = 'restore-target-not-absent'; Emit-Result; exit 0 }
    if (-not [IO.Path]::IsPathRooted($SnapshotFile) -or -not [IO.File]::Exists($SnapshotFile) -or $SnapshotFile.IndexOfAny([char[]]"`"'%`r`n`0") -ge 0) { throw 'invalid snapshot file' }
    $info = Get-Item -LiteralPath $SnapshotFile -Force
    if ($info.Length -le 0 -or $info.Length -gt 65536 -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'invalid snapshot file size or attributes' }
    $text = [IO.File]::ReadAllText($SnapshotFile, [Text.Encoding]::UTF8)
    if ((Get-Sha256 $text) -cne $ExpectedHash) { $result.state = 'conflict'; $result.reason = 'snapshot-file-hash-mismatch'; Emit-Result; exit 0 }
    $doc = $text | ConvertFrom-Json
    if ($null -eq $doc -or $doc.version -ne 1 -or $doc.path -cne $RegistryPath -or $null -eq $doc.tree -or [string]$doc.tree.relative -cne '') { throw 'invalid snapshot document' }
    $created = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($RegistryPath)
    if ($null -eq $created) { throw 'could not create restore target' }
    try { Write-SnapshotNode $created $doc.tree } finally { $created.Close() }
    Remove-OwnerRecord
    $after = Inspect
    $afterText = Get-SnapshotText
    if ($after.state -eq 'conflict' -or (Get-Sha256 $afterText) -cne $ExpectedHash) { $result.state = 'failed'; $result.reason = 'restore-verification-failed'; Emit-Result; exit 1 }
    $result.ok = $true; $result.state = $after.state
    Emit-Result
    exit 0
  }
  if ($Action -eq 'status') {
    $result.ok = $true
    $result.state = $view.state
    if ($view.state -eq 'owned') { $result.generation = $view.generation }
    Emit-Result
    exit 0
  }
  if ($Action -eq 'cleanup') {
    if ($view.state -notin @('absent', 'owned')) { $result.state = 'conflict'; $result.reason = 'foreign-or-modified'; Emit-Result; exit 0 }
    if (Active-Heartbeat) { $result.state = 'busy'; $result.reason = 'active-owner'; Emit-Result; exit 0 }
    if ($view.state -eq 'owned') {
      $launcherSource = Join-Path (Split-Path -Parent $EntrySource) 'protocol-launcher.vbs'
      foreach ($ownedFile in @(
        @{ Target = $entryPath; Source = $EntrySource; Legacy = $legacyEntryHashes },
        @{ Target = $launcherPath; Source = $launcherSource; Legacy = $legacyLauncherHashes }
      )) {
        if ([IO.File]::Exists($ownedFile.Target)) {
          $item = Get-Item -LiteralPath $ownedFile.Target -Force
          if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or -not [IO.File]::Exists($ownedFile.Source)) {
            $result.state = 'conflict'; $result.reason = 'modified-protocol-file'; Emit-Result; exit 0
          }
          $actualBytes = [IO.File]::ReadAllBytes($ownedFile.Target)
          if (-not (Test-OwnedProtocolBytes $actualBytes ([IO.File]::ReadAllBytes($ownedFile.Source)) $ownedFile.Legacy)) {
            $result.state = 'conflict'; $result.reason = 'modified-protocol-file'; Emit-Result; exit 0
          }
        }
      }
      Remove-Owned
      Remove-OwnerRecord
    }
    # A crash can occur after the registry was removed but before the stable
    # handler files were deleted. Exact owned bytes (or a known retired
    # release) are safe to remove even when the registry is already absent.
    # Modified or foreign bytes are never deleted.
    $launcherSource = Join-Path (Split-Path -Parent $EntrySource) 'protocol-launcher.vbs'
    foreach ($ownedFile in @(
      @{ Target = $entryPath; Source = $EntrySource; Legacy = $legacyEntryHashes },
      @{ Target = $launcherPath; Source = $launcherSource; Legacy = $legacyLauncherHashes }
    )) {
      if (-not [IO.File]::Exists($ownedFile.Target) -or -not [IO.File]::Exists($ownedFile.Source)) { continue }
      $item = Get-Item -LiteralPath $ownedFile.Target -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
      if (-not (Test-OwnedProtocolBytes ([IO.File]::ReadAllBytes($ownedFile.Target)) ([IO.File]::ReadAllBytes($ownedFile.Source)) $ownedFile.Legacy)) { continue }
      try { [IO.File]::Delete($ownedFile.Target) } catch { }
    }
    $cleaned = @(Remove-StaleRuntimeArtifacts $Generation)
    $result.ok = $true; $result.removed = ($view.state -eq 'owned'); $result.state = 'absent'
    if ($view.state -eq 'absent') { $result.reason = 'not-registered' }
    if ($cleaned.Count -gt 0) { $result.cleaned = $cleaned }
    Emit-Result
    exit 0
  }
  if ($Generation -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$') { throw 'invalid generation' }

  if (-not [IO.File]::Exists($pshomeExe)) { throw 'system PowerShell path is missing' }

  if ($Action -eq 'unregister') {
    if ($view.state -eq 'absent') { $result.ok = $true; $result.state = 'absent'; $result.reason = 'not-registered'; Emit-Result; exit 0 }
    if ($view.state -ne 'owned' -or ($view.command -ine $desiredCommand -and $view.command -ine $previousCommand) -or $view.generation -ine $Generation) {
      $result.state = 'conflict'; $result.reason = 'owner-or-content-mismatch'; Emit-Result; exit 0
    }
    Remove-Owned
    Remove-OwnerRecord $Generation
    # Runtime unregistration used to leave the stable handler files behind.
    # Remove only bytes we deployed (or an exact earlier release, modulo line
    # endings); a modified or foreign file is retained rather than overwritten.
    $launcherSource = Join-Path (Split-Path -Parent $EntrySource) 'protocol-launcher.vbs'
    foreach ($ownedFile in @(
      @{ Target = $entryPath; Source = $EntrySource; Legacy = $legacyEntryHashes },
      @{ Target = $launcherPath; Source = $launcherSource; Legacy = $legacyLauncherHashes }
    )) {
      if (-not [IO.File]::Exists($ownedFile.Target) -or -not [IO.File]::Exists($ownedFile.Source)) { continue }
      $item = Get-Item -LiteralPath $ownedFile.Target -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
      $actualBytes = [IO.File]::ReadAllBytes($ownedFile.Target)
      $expectedBytes = [IO.File]::ReadAllBytes($ownedFile.Source)
      if (-not (Test-OwnedProtocolBytes $actualBytes $expectedBytes $ownedFile.Legacy)) { continue }
      try { [IO.File]::Delete($ownedFile.Target) } catch { }
    }
    $result.ok = $true; $result.removed = $true; $result.state = 'absent'
    try { [IO.Directory]::Delete((Join-Path $StateRoot ('inbox\' + $Generation.ToLowerInvariant())), $true) } catch { }
    Emit-Result
    exit 0
  }

  if ($Action -eq 'register') {
    if ($OwnerPid -lt 0 -or ($OwnerPid -gt 0 -and ($LeaseMs -lt 1000 -or $LeaseMs -gt 60000))) { throw 'invalid runtime owner lease' }
    if ($view.state -eq 'conflict') { $result.state = 'conflict'; $result.reason = 'foreign-or-modified'; Emit-Result; exit 0 }
    # Upgrading an installed 0.3.x plugin must retire its known legacy handler.
    # Inspect admits that state only for the exact retired launch command.
    if ($view.state -eq 'owned' -and $view.command -ine $desiredCommand -and $view.command -ine $previousCommand) { $result.state = 'conflict'; $result.reason = 'foreign-command'; Emit-Result; exit 0 }
    # The registry lock serializes admission. A live different owner keeps its
    # registration even when the contender happened to start with a lower UUID.
    if ($view.state -eq 'owned' -and $view.generation -ine $Generation -and (Active-Heartbeat $view.generation)) {
      $result.state = 'conflict'; $result.reason = 'active-other-owner'; Emit-Result; exit 0
    }
    $launcherChange = $null
    try {
      $launcherChange = Deploy-Launcher
      Deploy-Entry
    } catch {
      Restore-LauncherChange $launcherChange
      throw
    }
    $meta = [ordered]@{ schema = $schema; generation = $Generation.ToLowerInvariant(); command = $desiredCommand } | ConvertTo-Json -Compress
    # Write the ownership record last. A failed update leaves the previous exact owner recoverable.
    $configuration = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($RegistryPath, $true)
    $created = $false
    $ownerBefore = Get-OwnerRecordSnapshot
    $ownerChanged = $false
    try {
      if ($null -eq $configuration) {
        $configuration = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($RegistryPath)
        $created = $true
      }
      $shell = $configuration.CreateSubKey('shell')
      $open = $shell.CreateSubKey('open')
      $command = $open.CreateSubKey('command')
      $command.SetValue('', $desiredCommand, [Microsoft.Win32.RegistryValueKind]::String)
      $command.Close(); $open.Close(); $shell.Close()
      $configuration.SetValue('URL Protocol', '', [Microsoft.Win32.RegistryValueKind]::String)
      $configuration.SetValue('', 'URL:DSH Notification Actions', [Microsoft.Win32.RegistryValueKind]::String)
      $configuration.SetValue('DSHNotifyOwnership', $meta, [Microsoft.Win32.RegistryValueKind]::String)
      if ($view.state -eq 'legacy') { $configuration.DeleteValue('Owner', $false) }
      # The native transaction is the single authority for runtime ownership.
      # Lifecycle bootstrap registrations deliberately leave no runtime ticket.
      if ($OwnerPid -gt 0) {
        Write-OwnerHeartbeat
        Write-OwnerRecord
      } else {
        Remove-OwnerRecord
      }
      $ownerChanged = $true
      $configuration.Close()
    } catch {
      if ($ownerChanged) { try { Restore-OwnerRecord $ownerBefore } catch { } }
      if ($null -ne $configuration) { $configuration.Close() }
      if ($view.state -in @('legacy', 'owned')) {
        try {
          $restore = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($RegistryPath, $true)
          if ($null -ne $restore) {
            try {
              $restoreShell = $restore.OpenSubKey('shell', $true)
              $restoreOpen = $restoreShell.OpenSubKey('open', $true)
              $restoreCommand = $restoreOpen.OpenSubKey('command', $true)
              try { $restoreCommand.SetValue('', $view.command, [Microsoft.Win32.RegistryValueKind]::String) } finally {
                $restoreCommand.Close(); $restoreOpen.Close(); $restoreShell.Close()
              }
              if ($view.state -eq 'owned') {
                $restore.SetValue('DSHNotifyOwnership', $view.rawMetadata, [Microsoft.Win32.RegistryValueKind]::String)
              } elseif ($restore.GetValueNames() -contains 'DSHNotifyOwnership') { $restore.DeleteValue('DSHNotifyOwnership', $false) }
              $restore.SetValue('', 'URL:DSH Notification Actions', [Microsoft.Win32.RegistryValueKind]::String)
              $restore.SetValue('URL Protocol', '', [Microsoft.Win32.RegistryValueKind]::String)
              if ($view.state -eq 'legacy') { $restore.SetValue('Owner', $view.generation, [Microsoft.Win32.RegistryValueKind]::String) }
            } finally { if ($null -ne $restore) { $restore.Close() } }
          }
        } catch { }
      }
      if ($created -and (Inspect).state -in @('absent', 'conflict')) {
        try { [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($RegistryPath, $false) } catch { }
      }
      Restore-LauncherChange $launcherChange
      throw
    }
    $result.ok = $true; $result.state = 'owned'
    Emit-Result
    exit 0
  }
} catch {
  $result.reason = $_.Exception.Message
  Emit-Result
  exit 1
} finally {
  if ($null -ne $lock) { $lock.Dispose() }
}
