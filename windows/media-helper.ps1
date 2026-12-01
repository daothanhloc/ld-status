# ld-status media helper (Windows PowerShell 5.1).
# Started once by the Node server in WSL. Protocol: JSON lines.
#   in : {"id":1,"cmd":"state"|"prev"|"playpause"|"next"|"voldown"|"volup"}
#   out: {"id":1,"ok":true,"media":{"status":"playing"|"paused"|"none","title":"","artist":"","app":""}}
#        {"id":1,"ok":false,"error":"..."}
$ErrorActionPreference = 'Stop'
# Explicit UTF-8 streams instead of [Console] encodings: those may not apply
# to redirected pipes (Vietnamese titles would turn into "?") and can throw
# when no console is attached.
$utf8NoBom = New-Object System.Text.UTF8Encoding $false
$script:In = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8NoBom)
$script:Out = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8NoBom)
$script:Out.AutoFlush = $true

# --- WinRT async helper -------------------------------------------------------
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$script:AsTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1

function Await($op, [Type]$resultType) {
  $task = $script:AsTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  if (-not $task.Wait(1500)) { throw 'winrt timeout' }
  return $task.Result
}

$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$script:Manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) `
  ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

# --- Media / volume keys --------------------------------------------------------
Add-Type -Namespace LdStatus -Name Keys -MemberDefinition @'
[DllImport("user32.dll")]
public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo);
public static void Press(byte vk) {
  keybd_event(vk, 0, 1, System.UIntPtr.Zero);       // KEYEVENTF_EXTENDEDKEY
  keybd_event(vk, 0, 1 | 2, System.UIntPtr.Zero);   // + KEYEVENTF_KEYUP
}
'@
$VK = @{ next = 0xB0; prev = 0xB1; playpause = 0xB3; voldown = 0xAE; volup = 0xAF }

# --- Commands ---------------------------------------------------------------------
function Get-MediaState {
  $session = $script:Manager.GetCurrentSession()
  if ($null -eq $session) {
    return @{ status = 'none'; title = ''; artist = ''; app = '' }
  }
  $props = Await ($session.TryGetMediaPropertiesAsync()) `
    ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $playback = [string]$session.GetPlaybackInfo().PlaybackStatus
  $status = switch ($playback) { 'Playing' { 'playing' } 'Paused' { 'paused' } default { 'paused' } }
  return @{
    status = $status
    title  = [string]$props.Title
    artist = [string]$props.Artist
    app    = [string]$session.SourceAppUserModelId   # shortened on the Node side
  }
}

function Invoke-Action([string]$cmd) {
  if ($cmd -eq 'voldown' -or $cmd -eq 'volup') {
    [LdStatus.Keys]::Press($VK[$cmd])
    return
  }
  $session = $script:Manager.GetCurrentSession()
  $useKey = $true
  if ($null -ne $session) {
    $op = switch ($cmd) {
      'prev'      { $session.TrySkipPreviousAsync() }
      'next'      { $session.TrySkipNextAsync() }
      'playpause' { $session.TryTogglePlayPauseAsync() }
    }
    try {
      # $false = the player refused; fall back to the media key.
      $useKey = -not [bool](Await $op ([bool]))
    } catch {
      # Timed out: the action may still complete, so a key press now could
      # skip twice or undo a toggle. Do nothing more.
      $useKey = $false
    }
  }
  if ($useKey) { [LdStatus.Keys]::Press($VK[$cmd]) }
  Start-Sleep -Milliseconds 150   # let the player update before we read state
}

function Write-Reply($obj) {
  $script:Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4))
}

# --- Main loop ----------------------------------------------------------------------
while ($null -ne ($line = $script:In.ReadLine())) {
  if ($line.Trim() -eq '') { continue }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    if ($req.cmd -ne 'state') {
      if (-not $VK.ContainsKey([string]$req.cmd)) { throw "unknown cmd $($req.cmd)" }
      Invoke-Action ([string]$req.cmd)
    }
    Write-Reply @{ id = $id; ok = $true; media = (Get-MediaState) }
  } catch {
    Write-Reply @{ id = $id; ok = $false; error = [string]$_.Exception.Message }
  }
}
