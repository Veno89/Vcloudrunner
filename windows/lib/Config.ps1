# Settings and secrets of this installation.

# The first free one is used. The standard ports give the shortest addresses.
$script:VcrPortChoices = @{
    'VCR_DASHBOARD_PORT'  = @(8000, 8010, 8020, 18000)
    'VCR_APPS_PORT'       = @(80, 8080, 8088, 8880, 18080)
    'VCR_APPS_HTTPS_PORT' = @(443, 8443, 9443, 18443)
    'VCR_DATABASE_PORT'   = @(5433, 5434, 15433, 25433)
}

# The first of 30 ports in a row, one for each application that other devices may open.
$script:VcrNetworkPortStarts = @(8100, 8200, 8300, 18100)
$script:VcrNetworkPortCount = 30

function Get-VcrConfigPath { return Join-Path (Get-VcrHome) 'vcloudrunner.env' }

function Read-VcrEnvFile([string]$Path) {
    $values = [ordered]@{}
    if (-not (Test-Path -LiteralPath $Path)) { return $values }
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') {
            $value = $Matches[2]
            $name = $Matches[1]
            if ($value -match '^"(.*)"$' -or $value -match "^'(.*)'$") { $value = $Matches[1] }
            $values[$name] = $value
        }
    }
    return $values
}

function Save-VcrConfig($Config) {
    $path = Get-VcrConfigPath
    $lines = @(
        '# Settings and secrets of this Vcloudrunner installation.'
        '# Keep a copy in a safe place: without ENCRYPTION_KEY, stored passwords cannot be read.'
    )
    foreach ($name in $Config.Keys) { $lines += "$name=$($Config[$name])" }
    Write-VcrFile $path (($lines -join "`n") + "`n")
    Protect-VcrFile $path
    if (Test-Path -LiteralPath "$path.bak") { Protect-VcrFile "$path.bak" }
}

function New-VcrSecret([int]$Bytes = 32) {
    $buffer = New-Object byte[] $Bytes
    $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $generator.GetBytes($buffer) } finally { $generator.Dispose() }
    return (($buffer | ForEach-Object { $_.ToString('x2') }) -join '')
}

function Test-VcrPortFree([int]$Port) {
    # Reserving a port is enough. Listening on it would make Windows ask whether PowerShell may
    # be reached from the network.
    foreach ($address in @([Net.IPAddress]::Loopback, [Net.IPAddress]::Any)) {
        $socket = New-Object Net.Sockets.Socket([Net.Sockets.AddressFamily]::InterNetwork, [Net.Sockets.SocketType]::Stream, [Net.Sockets.ProtocolType]::Tcp)
        $socket.ExclusiveAddressUse = $true
        try { $socket.Bind((New-Object Net.IPEndPoint($address, $Port))) } catch { return $false } finally { $socket.Close() }
    }
    return $true
}

function Find-VcrFreePort([int[]]$Candidates) {
    foreach ($port in $Candidates) { if (Test-VcrPortFree $port) { return $port } }
    Stop-WithProblem 'No free network port was found.' 'Close other server programs, such as IIS, XAMPP or Skype, and try again.'
}

function Get-VcrNetworkPorts([int]$Start) { return "$Start-$($Start + $script:VcrNetworkPortCount - 1)" }

function Find-VcrTakenPort([string]$Range) {
    # The first port of the range that another program uses, or 0.
    $first, $last = $Range.Split('-')
    foreach ($port in ([int]$first)..([int]$last)) { if (-not (Test-VcrPortFree $port)) { return $port } }
    return 0
}

function Find-VcrFreeNetworkPorts {
    foreach ($start in $script:VcrNetworkPortStarts) {
        $range = Get-VcrNetworkPorts $start
        if ((Find-VcrTakenPort $range) -eq 0) { return $range }
    }
    Stop-WithProblem 'No free network ports were found.' 'Close other server programs and try again.'
}

function Test-VcrVolumeExists([string]$Name) {
    return (Invoke-VcrTool 'docker' @('volume', 'inspect', $Name)).ExitCode -eq 0
}

function Initialize-VcrConfig {
    # Creates missing settings. Existing values are never changed, so this is safe to repeat.
    $path = Get-VcrConfigPath
    $config = Read-VcrEnvFile $path
    $isNew = $config.Count -eq 0

    if ($isNew) {
        $previous = Read-VcrEnvFile (Join-Path $script:VcrRoot '.env')
        if ($previous.Contains('ENCRYPTION_KEY')) {
            Write-VcrStep 'Taking over the settings of the existing installation (.env)'
            $config = $previous
            # Earlier versions used test domains that need internet access. Applications now get
            # addresses such as http://name.localhost, which always work on this computer.
            if ($config.Contains('PLATFORM_DOMAIN')) { $config.Remove('PLATFORM_DOMAIN') }
        }
        elseif (Test-VcrVolumeExists "$($script:VcrComposeProject)_postgres_data") {
            # New secrets would lock the existing data away for good.
            Stop-WithProblem 'Data of an earlier installation exists, but its settings file is missing.' `
                "Put your copy of the settings file back at $path, then start again. If there is no copy and the old data may be deleted, choose Uninstall first."
        }
    }

    $changed = $isNew
    foreach ($secret in @(@('ENCRYPTION_KEY', 32), @('POSTGRES_PASSWORD', 24), @('APPS_POSTGRES_PASSWORD', 24), @('REDIS_PASSWORD', 24), @('HOST_AGENT_TOKEN', 32))) {
        if (-not $config.Contains($secret[0]) -or -not $config[$secret[0]]) {
            if ($secret[0] -eq 'APPS_POSTGRES_PASSWORD' -and (Test-VcrVolumeExists "$($script:VcrComposeProject)_apps_postgres_data")) {
                # That server was created with the platform password, which stays its password.
                $config[$secret[0]] = $config['POSTGRES_PASSWORD']
            }
            else { $config[$secret[0]] = New-VcrSecret $secret[1] }
            $changed = $true
        }
    }
    if (-not $config.Contains('VCR_DASHBOARD_PORT')) {
        $config['VCR_DASHBOARD_PORT'] = [string](Find-VcrFreePort $script:VcrPortChoices['VCR_DASHBOARD_PORT'])
        $changed = $true
    }
    if (-not $config.Contains('VCR_APPS_PORT')) {
        # Port 80 gives the shortest addresses, but other programs often use it.
        $config['VCR_APPS_PORT'] = [string](Find-VcrFreePort $script:VcrPortChoices['VCR_APPS_PORT'])
        $changed = $true
    }
    if (-not $config.Contains('VCR_APPS_HTTPS_PORT')) {
        $config['VCR_APPS_HTTPS_PORT'] = [string](Find-VcrFreePort $script:VcrPortChoices['VCR_APPS_HTTPS_PORT'])
        $changed = $true
    }
    if (-not $config.Contains('VCR_DATABASE_PORT')) {
        $config['VCR_DATABASE_PORT'] = [string](Find-VcrFreePort $script:VcrPortChoices['VCR_DATABASE_PORT'])
        $changed = $true
    }
    if (-not $config.Contains('VCR_NETWORK_PORTS')) {
        # An installation from before this setting uses the first ones already.
        $config['VCR_NETWORK_PORTS'] = $(if ($isNew) { Find-VcrFreeNetworkPorts } else { Get-VcrNetworkPorts $script:VcrNetworkPortStarts[0] })
        $changed = $true
    }
    if (-not $config.Contains('VCR_NETWORK_BIND')) { $config['VCR_NETWORK_BIND'] = '127.0.0.1'; $changed = $true }

    if ($changed) { Save-VcrConfig $config }
    return $config
}
