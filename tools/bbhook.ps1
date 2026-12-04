param([string]$url)
$self = Get-CimInstance Win32_Process -Filter "ProcessId=$PID"
$parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($self.ParentProcessId)"
$gp = if ($parent) { Get-CimInstance Win32_Process -Filter "ProcessId=$($parent.ParentProcessId)" } else { $null }
$pname = if ($parent) { "$($parent.Name)($($parent.ProcessId))" } else { 'unknown' }
$gname = if ($gp) { " <- $($gp.Name)($($gp.ProcessId))" } else { '' }
Add-Content -Path 'E:\idy\data\bitbrowser-calls.log' -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  url=$url  caller=$pname$gname" -Encoding UTF8
