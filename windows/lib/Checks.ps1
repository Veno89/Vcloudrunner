# Checks of this computer. Each returns an object with a plain-English result and a fix.

function New-VcrCheck([string]$Id, [string]$Title, [string]$Status, [string]$Detail, [string]$Fix = '', [string]$Link = '') {
    return [pscustomobject]@{ Id = $Id; Title = $Title; Status = $Status; Detail = $Detail; Fix = $Fix; Link = $Link }
}

function Test-VcrWindowsVersion {
    if (-not $script:VcrIsWindows) { return New-VcrCheck 'windows' 'Windows version' 'ok' 'Not Windows (development computer)' }
    $build = [Environment]::OSVersion.Version.Build
    $name = $(if ($build -ge 22000) { 'Windows 11' } else { 'Windows 10' })
    $minimum = $(if ($build -ge 22000) { 22631 } else { 19045 })
    if (-not [Environment]::Is64BitOperatingSystem) { return New-VcrCheck 'windows' 'Windows version' 'failed' 'This is a 32-bit version of Windows.' 'Docker Desktop needs a 64-bit version of Windows.' }
    if ($build -lt $minimum) {
        return New-VcrCheck 'windows' 'Windows version' 'failed' "$name build $build is too old for current versions of Docker Desktop." 'Open Settings > Windows Update and install all updates.' 'https://docs.docker.com/desktop/setup/install/windows-install/'
    }
    return New-VcrCheck 'windows' 'Windows version' 'ok' "$name, build $build"
}

function Test-VcrWsl {
    if (-not $script:VcrIsWindows) { return New-VcrCheck 'wsl' 'Windows Subsystem for Linux' 'ok' 'Not needed here' }
    $link = 'https://learn.microsoft.com/windows/wsl/install'
    $result = Invoke-VcrTool 'wsl.exe' @('--version') 20
    # wsl.exe writes UTF-16 text, which arrives with zero characters in between.
    $text = ($result.Output + $result.ErrorOutput) -replace "`0", ''
    if ($result.Missing -or $result.ExitCode -ne 0) {
        return New-VcrCheck 'wsl' 'Windows Subsystem for Linux' 'failed' 'WSL is not installed or is an old version.' 'Open the Start menu, type "PowerShell", choose "Run as administrator", type: wsl --install   Then restart the computer.' $link
    }
    if ($text -match '(\d+)\.(\d+)\.(\d+)') {
        $version = New-Object Version ([int]$Matches[1]), ([int]$Matches[2]), ([int]$Matches[3])
        if ($version -lt (New-Object Version 2, 1, 5)) {
            return New-VcrCheck 'wsl' 'Windows Subsystem for Linux' 'failed' "WSL $version is too old. Docker Desktop needs 2.1.5 or later." 'Open PowerShell as administrator and type: wsl --update' $link
        }
        return New-VcrCheck 'wsl' 'Windows Subsystem for Linux' 'ok' "Version $version"
    }
    return New-VcrCheck 'wsl' 'Windows Subsystem for Linux' 'ok' 'Installed'
}

function Get-VcrDockerFolders {
    # For all users of the computer, and for one user, which is what the installer suggests now.
    return @((Join-Path $env:ProgramFiles 'Docker\Docker'), (Join-Path $env:LOCALAPPDATA 'Programs\DockerDesktop'))
}

function Add-VcrDockerToPath([string[]]$Folders) {
    # Windows tells programs that were already open nothing about a new installation.
    if (Get-Command 'docker.exe' -ErrorAction SilentlyContinue) { return }
    foreach ($folder in $Folders) {
        $programs = Join-Path $folder 'resources\bin'
        if (Test-Path -LiteralPath (Join-Path $programs 'docker.exe')) { $env:Path = "$programs;$env:Path"; return }
    }
}

function Test-VcrDockerInstalled {
    $result = Invoke-VcrTool 'docker' @('--version') 20
    if ($result.Missing -or $result.ExitCode -ne 0) {
        return New-VcrCheck 'docker' 'Docker Desktop' 'failed' 'Docker Desktop is not installed.' 'Download and install Docker Desktop, restart the computer, and open Docker Desktop once to accept its terms.' 'https://docs.docker.com/desktop/setup/install/windows-install/'
    }
    $compose = Invoke-VcrTool 'docker' @('compose', 'version', '--short') 20
    if ($compose.ExitCode -ne 0 -or $compose.Output -notmatch '^v?(\d+)\.(\d+)' -or ([int]$Matches[1] -eq 2 -and [int]$Matches[2] -lt 24)) {
        return New-VcrCheck 'docker' 'Docker Desktop' 'failed' 'This version of Docker Desktop is too old.' 'Open Docker Desktop and install the offered update.' 'https://docs.docker.com/desktop/release-notes/'
    }
    return New-VcrCheck 'docker' 'Docker Desktop' 'ok' $result.Output.Trim()
}

function Get-VcrDockerInfo {
    $result = Invoke-VcrTool 'docker' @('info', '--format', '{{.OSType}}|{{.MemTotal}}|{{.NCPU}}|{{.ServerVersion}}|{{.OperatingSystem}}') 25
    if ($result.ExitCode -ne 0) { return $null }
    $parts = $result.Output.Trim().Split('|')
    if ($parts.Count -lt 5 -or -not $parts[3]) { return $null }
    return [pscustomobject]@{ OsType = $parts[0]; MemoryBytes = [long]$parts[1]; Cpus = [int]$parts[2]; Version = $parts[3]; Name = $parts[4] }
}

function Test-VcrDockerEngine($Info, [bool]$StartsNext = $false) {
    if (-not $Info -and $StartsNext) { return New-VcrCheck 'engine' 'Docker engine' 'skipped' 'Docker Desktop is closed. It is started in a moment.' }
    if (-not $Info) { return New-VcrCheck 'engine' 'Docker engine' 'failed' 'Docker Desktop is not running.' 'Start Docker Desktop from the Start menu and wait until it says that the engine is running.' }
    if ($Info.OsType -ne 'linux') { return New-VcrCheck 'engine' 'Docker engine' 'failed' 'Docker Desktop is set to Windows containers.' 'Right-click the Docker icon near the clock and choose "Switch to Linux containers".' }
    return New-VcrCheck 'engine' 'Docker engine' 'ok' "Version $($Info.Version), Linux containers"
}

function Test-VcrMemory($Info) {
    if (-not $Info) { return New-VcrCheck 'memory' 'Memory for Docker' 'skipped' 'Known once Docker is running' }
    $gigabytes = [Math]::Round($Info.MemoryBytes / 1GB, 1)
    if ($gigabytes -lt 1.8) { return New-VcrCheck 'memory' 'Memory for Docker' 'failed' "Docker may only use $gigabytes GB." 'Vcloudrunner needs at least 2 GB, and 4 GB or more is recommended. Raise the limit in the file .wslconfig in your user folder.' 'https://learn.microsoft.com/windows/wsl/wsl-config' }
    if ($gigabytes -lt 3.5) { return New-VcrCheck 'memory' 'Memory for Docker' 'warning' "Docker may use $gigabytes GB. That is enough for a few small applications." 'Close other programs, or raise the limit in .wslconfig.' 'https://learn.microsoft.com/windows/wsl/wsl-config' }
    return New-VcrCheck 'memory' 'Memory for Docker' 'ok' "$gigabytes GB, $($Info.Cpus) processors"
}

function Test-VcrDisk {
    $path = $(if ($script:VcrIsWindows) { $env:SystemDrive + '\' } else { '/' })
    $free = [Math]::Round((New-Object IO.DriveInfo $path).AvailableFreeSpace / 1GB, 1)
    if ($free -lt 6) { return New-VcrCheck 'disk' 'Disk space' 'failed' "Only $free GB is free." 'Free up at least 10 GB, for example under Settings > System > Storage.' }
    if ($free -lt 20) { return New-VcrCheck 'disk' 'Disk space' 'warning' "$free GB is free. Building applications needs room." 'Keep 20 GB or more free.' }
    return New-VcrCheck 'disk' 'Disk space' 'ok' "$free GB free"
}

function Get-VcrPortOwner([int]$Port) {
    if (-not $script:VcrIsWindows) { return '' }
    try {
        $connection = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop | Select-Object -First 1
        $process = Get-Process -Id $connection.OwningProcess -ErrorAction Stop
        if ($process.Id -eq 4) { return 'a Windows web service (often IIS)' }
        return $process.ProcessName
    }
    catch { return '' }
}

function Test-VcrPorts($Config) {
    if (Test-VcrProxyRunning) { return New-VcrCheck 'ports' 'Network ports' 'ok' 'In use by Vcloudrunner itself' }
    foreach ($name in $script:VcrPortChoices.Keys) {
        if (-not $Config.Contains($name)) { continue }
        $port = [int]$Config[$name]
        if (-not (Test-VcrPortFree $port)) {
            $owner = Get-VcrPortOwner $port
            $by = $(if ($owner) { " by $owner" } else { ' by another program' })
            return New-VcrCheck 'ports' 'Network ports' 'failed' "Port $port is already used$by." 'Close that program, or choose Repair to let Vcloudrunner use another port.'
        }
    }
    $taken = $(if ($Config.Contains('VCR_NETWORK_PORTS')) { Find-VcrTakenPort $Config['VCR_NETWORK_PORTS'] } else { 0 })
    if ($taken -ne 0) {
        $owner = Get-VcrPortOwner $taken
        $by = $(if ($owner) { " by $owner" } else { ' by another program' })
        return New-VcrCheck 'ports' 'Network ports' 'failed' "Port $taken is already used$by." 'Close that program, or choose Repair to let Vcloudrunner use another port.'
    }
    return New-VcrCheck 'ports' 'Network ports' 'ok' 'Free'
}

function Test-VcrHomeNetwork($Config) {
    # Only reads the settings of Windows. Changing them is up to the person.
    if (-not $Config.Contains('VCR_NETWORK_BIND') -or $Config['VCR_NETWORK_BIND'] -eq '127.0.0.1' -or -not $script:VcrIsWindows) { return $null }
    try {
        # A VPN has a profile as well, but no router. Phones never come through it.
        $connections = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop | Where-Object { $_.NextHop -ne '0.0.0.0' } | ForEach-Object { $_.InterfaceIndex })
        $public = @(Get-NetConnectionProfile -ErrorAction Stop | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.InterfaceIndex -in $connections })
    }
    catch { return $null }
    if ($public.Count -gt 0) {
        return New-VcrCheck 'network' 'Home network' 'warning' "Windows treats `"$($public[0].Name)`" as a public network, so other devices are usually blocked." 'If this is your home network, open Settings > Network & internet, choose the connection and select Private network.'
    }
    return New-VcrCheck 'network' 'Home network' 'ok' 'Set to private'
}

function Test-VcrProxyRunning {
    # Whichever service has the ports: before December 2026 it was the proxy itself.
    $result = Invoke-VcrTool 'docker' @('ps', '--filter', "label=com.docker.compose.project=$($script:VcrComposeProject)", '--format', '{{.Ports}}')
    return $result.ExitCode -eq 0 -and $result.Output.Contains('->')
}

function Get-VcrChecks([bool]$StartsNext = $false) {
    $checks = @((Test-VcrWindowsVersion), (Test-VcrWsl), (Test-VcrDockerInstalled))
    $info = $(if ($checks[2].Status -eq 'ok') { Get-VcrDockerInfo } else { $null })
    $checks += @((Test-VcrDockerEngine $info $StartsNext), (Test-VcrMemory $info), (Test-VcrDisk))
    if ($info) { $checks += Test-VcrPorts (Read-VcrEnvFile (Get-VcrConfigPath)) }
    $network = Test-VcrHomeNetwork (Read-VcrEnvFile (Get-VcrConfigPath))
    if ($network) { $checks += $network }
    return $checks
}

function Show-VcrChecks($Checks) {
    foreach ($check in $Checks) {
        $text = "$($check.Title): $($check.Detail)"
        switch ($check.Status) {
            'ok' { Write-VcrOk $text }
            'failed' { Write-VcrProblem $text }
            default { Write-VcrNote $text }
        }
        if ($check.Status -in @('failed', 'warning')) {
            if ($check.Fix) { Write-Host "            $($check.Fix)" }
            if ($check.Link) { Write-Host "            More: $($check.Link)" -ForegroundColor DarkGray }
        }
    }
}
