# Test helper (Windows only): what Windows' media controls show, which is what headphone buttons are sent to.
# -Mode list: read-only. -Mode toggle|next|prev: sends that command to the ONE media session whose title and artist
# are exactly -Title and -Artist (never to another app's session), -Repeat times in a row, like quick presses.
param([string]$Mode = 'list', [string]$Title = '', [string]$Artist = '', [int]$Repeat = 1)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$out = @()
foreach ($s in $mgr.GetSessions()) {
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $i = $s.GetPlaybackInfo()
  $row = [ordered]@{ app = $s.SourceAppUserModelId; title = $p.Title; artist = $p.Artist; status = "$($i.PlaybackStatus)"; next = $i.Controls.IsNextEnabled; prev = $i.Controls.IsPreviousEnabled; sent = $null }
  if ($Mode -ne 'list' -and $Title -and $p.Title -ceq $Title -and $p.Artist -ceq $Artist) {
    for ($n = 0; $n -lt $Repeat; $n++) {
      $r = switch ($Mode) {
        'toggle' { Await ($s.TryTogglePlayPauseAsync()) ([bool]) }
        'next' { Await ($s.TrySkipNextAsync()) ([bool]) }
        'prev' { Await ($s.TrySkipPreviousAsync()) ([bool]) }
      }
      $row.sent = "$Mode x$($n + 1) -> $r"
    }
  }
  $out += [pscustomobject]$row
}
ConvertTo-Json -InputObject @($out) -Compress
