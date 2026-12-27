# Starting, stopping and updating the platform's own services.

function Get-VcrComposeArguments {
    return @('compose', '--project-name', $script:VcrComposeProject, '--env-file', (Get-VcrConfigPath), '--file', (Join-Path $script:VcrRoot 'docker-compose.yml'))
}

function Invoke-VcrCompose([string[]]$Arguments, [int]$TimeoutSeconds = 120) {
    return Invoke-VcrTool 'docker' ((Get-VcrComposeArguments) + $Arguments) $TimeoutSeconds
}

function Start-VcrDockerDesktop {
    if (Get-VcrDockerInfo) { return }
    if (-not $script:VcrIsWindows) { Stop-WithProblem 'Docker is not running.' 'Start Docker and try again.' }

    Write-VcrStep 'Starting Docker Desktop (this can take a few minutes)'
    $started = Invoke-VcrTool 'docker' @('desktop', 'start', '--detach') 60
    if ($started.ExitCode -ne 0) {
        $program = Get-VcrDockerFolders | ForEach-Object { Join-Path $_ 'Docker Desktop.exe' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        if ($program) { Start-Process -FilePath $program | Out-Null }
    }
    for ($second = 0; $second -lt 240; $second += 3) {
        if (Get-VcrDockerInfo) { return }
        Start-Sleep -Seconds 3
    }
    Stop-WithProblem 'Docker Desktop did not start in time.' 'Open Docker Desktop and look for a message there, for example to accept its terms. Then start Vcloudrunner again.'
}

function Test-VcrImagesPresent {
    foreach ($name in @('api', 'worker', 'dashboard')) {
        if ((Invoke-VcrTool 'docker' @('image', 'inspect', "vcloudrunner-platform/$name")).ExitCode -ne 0) { return $false }
    }
    return $true
}

function Get-VcrBasePrograms {
    # Named one by one: Docker would look for the platform's own images on the internet, and give up.
    $names = @('postgres', 'apps-postgres', 'redis', 'caddy')
    if ((Read-VcrEnvFile (Get-VcrConfigPath)).Contains('CLOUDFLARED_TOKEN')) { $names += 'cloudflared' }
    return $names
}

function Get-VcrProgramsCheckedPath { return Join-Path (Get-VcrHome) 'programs-checked.txt' }

function Save-VcrProgramsChecked {
    # The dashboard reminds the person when this day is long ago.
    Write-VcrFile (Get-VcrProgramsCheckedPath) ([DateTime]::UtcNow.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture))
}

function Update-VcrBasePrograms {
    # Databases, proxy and tunnel come ready-made. Docker keeps the first copy forever, also when
    # security fixes were published for it. Without internet access, the stored ones are used.
    Write-VcrStep 'Looking for newer versions of the database and network programs'
    $result = Invoke-VcrCompose (@('--profile', 'tunnel', 'pull', '--quiet') + (Get-VcrBasePrograms)) 1200
    if ($result.ExitCode -eq 0) { Save-VcrProgramsChecked } else { Write-VcrNote 'They could not be downloaded. The stored versions are used.' }
}

function Build-VcrPlatform([bool]$Newest) {
    Write-VcrStep 'Preparing Vcloudrunner. The first time takes about 3 to 10 minutes.'
    $log = Join-Path (Get-VcrHome) 'last-build.log'
    if ($Newest) { Update-VcrBasePrograms }
    # A new installation downloads them anyway.
    elseif (-not (Test-Path -LiteralPath (Get-VcrProgramsCheckedPath))) { Save-VcrProgramsChecked }
    # A new day makes Docker install the newest fixes of the system. The same day uses what is stored.
    $env:VCR_FIXES_OF = $(if (Test-Path -LiteralPath (Get-VcrProgramsCheckedPath)) { [IO.File]::ReadAllText((Get-VcrProgramsCheckedPath)).Trim() } else { '' })
    # One after another: all three at once need more memory than a small computer has to spare.
    $output = ''
    foreach ($part in @('api', 'worker', 'dashboard')) {
        $result = Invoke-VcrCompose (@('--progress', 'plain', 'build') + @($(if ($Newest) { '--pull' }) | Where-Object { $_ }) + @($part)) 3600
        $output += $result.Output + $result.ErrorOutput
        if ($result.ExitCode -ne 0) { break }
    }
    [IO.File]::WriteAllText($log, $output)
    if ($result.ExitCode -ne 0) {
        $text = $result.ErrorOutput
        if ($text -match 'no space left on device') { Stop-WithProblem 'The disk is full.' 'Free up at least 10 GB and try again.' }
        if ($text -match 'TLS handshake|timeout|no such host|network is unreachable|EAI_AGAIN|ENOTFOUND') { Stop-WithProblem 'The download was interrupted.' 'Check the internet connection and try again. Finished parts are kept.' }
        Stop-WithProblem 'Vcloudrunner could not be prepared.' "Technical details are in $log"
    }
}

function Get-VcrServiceStates {
    $result = Invoke-VcrCompose @('ps', '--all', '--format', '{{.Service}}|{{.State}}|{{.Health}}') 30
    $states = [ordered]@{}
    if ($result.ExitCode -ne 0) { return $states }
    foreach ($line in ($result.Output -split "`r?`n")) {
        $parts = $line.Split('|')
        if ($parts.Count -eq 3) { $states[$parts[0]] = $(if ($parts[2]) { $parts[2] } else { $parts[1] }) }
    }
    return $states
}

$script:VcrServiceNames = [ordered]@{
    'postgres'      = 'Platform database'
    'apps-postgres' = 'Application databases'
    'redis'         = 'Task queue'
    'api'           = 'Control service'
    'worker'        = 'Deployment service'
    'dashboard'     = 'Dashboard'
    'caddy'         = 'Web addresses'
    'edge'          = 'Connection to this computer'
}

function Show-VcrServiceStates {
    $states = Get-VcrServiceStates
    $healthy = $true
    foreach ($service in $script:VcrServiceNames.Keys) {
        $state = $(if ($states.Contains($service)) { $states[$service] } else { 'not started' })
        if ($state -eq 'healthy') { Write-VcrOk $script:VcrServiceNames[$service] }
        else { $healthy = $false; Write-VcrProblem "$($script:VcrServiceNames[$service]): $state" }
    }
    return $healthy
}

function Start-VcrServices {
    Write-VcrStep 'Starting services'
    $result = Invoke-VcrCompose @('up', '--detach', '--remove-orphans', '--wait', '--wait-timeout', '240') 300
    if ($result.ExitCode -eq 0) { return }

    if ($result.ErrorOutput -match 'port is already allocated|address already in use|ports are not available|forbidden by its access permissions') {
        Stop-WithProblem 'Another program uses a network port that Vcloudrunner needs.' 'Choose Repair to let Vcloudrunner use another port.'
    }
    [void](Show-VcrServiceStates)
    [IO.File]::WriteAllText((Join-Path (Get-VcrHome) 'last-start.log'), (Protect-VcrText ($result.Output + $result.ErrorOutput)))
    Stop-WithProblem 'Not every part of Vcloudrunner started.' 'Choose Repair. If that does not help, choose Diagnostics to collect the details.'
}

function Start-VcrTunnel($Config) {
    # Started after everything else and without waiting: a problem with the tunnel must not keep
    # applications on this computer from running.
    if (-not $Config.Contains('CLOUDFLARED_TOKEN') -or -not $Config['CLOUDFLARED_TOKEN']) { return }
    $result = Invoke-VcrCompose @('--profile', 'tunnel', 'up', '--detach', '--no-deps', 'cloudflared') 300
    if ($result.ExitCode -ne 0) { Write-VcrNote 'The tunnel for internet access could not be started. Everything else works.' }
}

function Test-VcrDashboard([string]$Port) {
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
        try {
            $request = [Net.WebRequest]::Create("http://127.0.0.1:$Port/api/alive")
            $request.Timeout = 3000
            $request.Proxy = $null
            $response = $request.GetResponse()
            try { if ([int]$response.StatusCode -eq 200) { return $true } } finally { $response.Close() }
        }
        catch { Start-Sleep -Milliseconds 750 }
    }
    return $false
}

function Get-VcrDashboardUrl { return "http://localhost:$((Read-VcrEnvFile (Get-VcrConfigPath))['VCR_DASHBOARD_PORT'])" }

function Open-VcrDashboard {
    $url = Get-VcrDashboardUrl
    if ($script:VcrNoBrowser -or -not $script:VcrIsWindows) { Write-Host "  Dashboard: $url"; return }
    Start-Process $url | Out-Null
}

function Start-Vcr([switch]$Rebuild, [switch]$Newest) {
    Write-VcrTitle 'Starting Vcloudrunner'
    $checks = @((Test-VcrWindowsVersion), (Test-VcrWsl), (Test-VcrDockerInstalled), (Test-VcrDisk))
    $failed = @($checks | Where-Object { $_.Status -eq 'failed' })
    if ($failed.Count -gt 0) {
        Show-VcrChecks $failed
        Stop-WithProblem 'This computer is not ready yet.' 'Follow the steps above, then start again.'
    }

    Start-VcrDockerDesktop
    $engine = @((Test-VcrDockerEngine (Get-VcrDockerInfo)), (Test-VcrMemory (Get-VcrDockerInfo))) | Where-Object { $_.Status -eq 'failed' }
    if ($engine) { Show-VcrChecks $engine; Stop-WithProblem 'Docker is not ready yet.' 'Follow the steps above, then start again.' }

    $config = Initialize-VcrConfig
    $ports = Test-VcrPorts $config
    if ($ports.Status -eq 'failed') { Show-VcrChecks @($ports); Stop-WithProblem 'A network port is in use.' 'Choose Repair to let Vcloudrunner use another port.' }

    $earlier = $null
    if ($Rebuild -or -not (Test-VcrImagesPresent)) {
        $earlier = Get-VcrImageIds 'latest'
        Build-VcrPlatform ([bool]$Newest)
    }
    Start-VcrServices
    if ($earlier) { Remove-VcrOldImages @($earlier) }
    if (-not (Test-VcrDashboard $config['VCR_DASHBOARD_PORT'])) { Stop-WithProblem 'The dashboard does not answer.' 'Choose Repair.' }
    Start-VcrTunnel $config
    Start-VcrAgent
    Write-VcrOk "Vcloudrunner is ready at $(Get-VcrDashboardUrl)"
}

function Get-VcrAppContainers {
    $result = Invoke-VcrTool 'docker' @('ps', '--quiet', '--filter', 'label=vcloudrunner.managed=true', '--filter', 'label=vcloudrunner.role=app')
    return @($result.Output -split "`r?`n" | Where-Object { $_ })
}

function Stop-Vcr {
    Write-VcrTitle 'Stopping Vcloudrunner'
    Stop-VcrAgent
    if (-not (Get-VcrDockerInfo)) { Write-VcrOk 'Docker is not running, so nothing else has to be stopped.'; return }
    # The deployment service goes first, or it would start the applications again.
    [void](Invoke-VcrCompose @('stop', 'worker') 60)
    $apps = @(Get-VcrAppContainers)
    if ($apps.Count -gt 0) {
        Write-VcrStep "Stopping $($apps.Count) application(s). They start again together with Vcloudrunner."
        [void](Invoke-VcrTool 'docker' (@('stop', '--timeout', '30') + $apps) 180)
    }
    $result = Invoke-VcrCompose @('--profile', 'tunnel', 'stop') 180
    if ($result.ExitCode -ne 0) { Stop-WithProblem 'Some services could not be stopped.' 'Quit Docker Desktop to stop everything.' }
    Write-VcrOk 'Stopped. Your applications, databases and settings are kept.'
}

function Repair-Vcr {
    Write-VcrTitle 'Repairing Vcloudrunner'
    Write-VcrStep 'Your applications, databases and settings are kept.'
    Start-VcrDockerDesktop
    $config = Initialize-VcrConfig
    [void](Invoke-VcrCompose @('stop', 'edge', 'caddy') 60)
    foreach ($name in $script:VcrPortChoices.Keys) {
        if (-not (Test-VcrPortFree ([int]$config[$name]))) {
            $old = $config[$name]
            $config[$name] = [string](Find-VcrFreePort $script:VcrPortChoices[$name])
            Save-VcrConfig $config
            Write-VcrNote "Port $old is taken, so port $($config[$name]) is used from now on. Addresses change accordingly."
        }
    }
    if ((Find-VcrTakenPort $config['VCR_NETWORK_PORTS']) -ne 0) {
        $config['VCR_NETWORK_PORTS'] = Find-VcrFreeNetworkPorts
        Save-VcrConfig $config
        Write-VcrNote "Other devices use the ports $($config['VCR_NETWORK_PORTS']) from now on. The dashboard shows the new addresses."
    }
    Stop-VcrAgent
    Start-Vcr -Rebuild
}

function Backup-VcrPlatformDatabase([string]$Reason) {
    # Written inside the container first: PowerShell would damage binary output.
    $folder = Join-Path (Get-VcrHome) 'backups'
    if (-not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder | Out-Null }
    $file = Join-Path $folder "platform-$Reason-$(Get-Date -Format 'yyyyMMdd-HHmmss').dump"
    $dump = Invoke-VcrCompose @('exec', '-T', 'postgres', 'pg_dump', '-U', 'postgres', '-Fc', '-f', '/tmp/platform.dump', 'vcloudrunner') 300
    if ($dump.ExitCode -ne 0) { Stop-WithProblem 'The safety backup failed, so nothing was changed.' 'Start Vcloudrunner first, then try again.' }
    $copy = Invoke-VcrCompose @('cp', 'postgres:/tmp/platform.dump', $file) 120
    [void](Invoke-VcrCompose @('exec', '-T', 'postgres', 'rm', '-f', '/tmp/platform.dump') 30)
    if ($copy.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $file)) { Stop-WithProblem 'The safety backup could not be saved, so nothing was changed.' "Check that there is space in $folder" }
    Protect-VcrFile $file
    Get-ChildItem -LiteralPath $folder -Filter 'platform-*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -Skip 10 | Remove-Item -Force
    return $file
}

function Update-Vcr {
    Write-VcrTitle 'Updating Vcloudrunner'
    Start-VcrDockerDesktop
    if (Test-Path -LiteralPath (Join-Path $script:VcrRoot '.git')) {
        $status = Invoke-VcrTool 'git' @('-C', $script:VcrRoot, 'status', '--porcelain')
        if ($status.Missing) { Stop-WithProblem 'Git is needed to download updates.' 'Install Git from https://git-scm.com/download/win, or replace the program folder with a newly downloaded copy.' }
        if ($status.Output.Trim()) { Stop-WithProblem 'The program folder contains changed files, so it was not updated.' 'Undo or commit the changes in the Vcloudrunner folder, then try again.' }
        $file = Backup-VcrPlatformDatabase 'before-update'
        Write-VcrOk "Safety backup: $file"
        $pull = Invoke-VcrTool 'git' @('-C', $script:VcrRoot, 'pull', '--ff-only') 300
        if ($pull.ExitCode -ne 0) { Stop-WithProblem 'The update could not be downloaded.' $pull.ErrorOutput.Trim() }
        Write-VcrStep $pull.Output.Trim()
        Start-VcrOtherVersion
        return
    }
    $file = Backup-VcrPlatformDatabase 'before-update'
    Write-VcrOk "Safety backup: $file"
    $state = Receive-VcrUpdate
    if ($state -eq 'installed') { Start-VcrOtherVersion } else { Complete-VcrUpdate ($state -ne 'offline') }
}

function Complete-VcrUpdate([bool]$Online = $true) {
    # Also without a new version: files that somebody changed here only take effect like this.
    Stop-VcrAgent
    Save-VcrImages
    Start-Vcr -Rebuild -Newest:$Online
    Install-VcrShortcuts
}

function Protect-VcrText([string]$Text) {
    # Removes every secret of this installation, and anything that looks like a password in an address.
    $config = Read-VcrEnvFile (Get-VcrConfigPath)
    foreach ($name in $config.Keys) {
        if ($name -match 'KEY|PASSWORD|TOKEN|SECRET' -and $config[$name].Length -ge 6) { $Text = $Text.Replace($config[$name], '[hidden]') }
    }
    return [regex]::Replace($Text, '(?<=://[^/\s:@]*:)[^@/\s]+(?=@)', '[hidden]')
}

function Save-VcrDiagnostics {
    Write-VcrTitle 'Collecting diagnostic information'
    $lines = @("Vcloudrunner diagnostics, $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')", "Program folder: $($script:VcrRoot)", "Version: $(if ($record = Read-VcrProgramRecord) { $record.Id } else { 'not recorded' })", "PowerShell $($PSVersionTable.PSVersion)", '')
    foreach ($check in Get-VcrChecks) { $lines += "[$($check.Status)] $($check.Title): $($check.Detail)" }
    $lines += ''
    $states = Get-VcrServiceStates
    foreach ($service in $states.Keys) { $lines += "$service = $($states[$service])" }
    $lines += "Folder helper = $(if (Test-VcrAgentRunning) { 'running' } else { 'not running' })"
    foreach ($command in @(@('version'), @('system', 'df'))) { $lines += @('', "=== docker $($command -join ' ')", (Invoke-VcrTool 'docker' $command 60).Output) }
    if (Get-VcrDockerInfo) {
        foreach ($service in $script:VcrServiceNames.Keys) {
            $lines += @('', "=== Last messages: $service", ($(Invoke-VcrCompose @('logs', '--no-color', '--tail', '80', $service) 30).Output))
        }
    }
    $agentLog = Join-Path (Get-VcrHome) 'agent.log'
    if (Test-Path -LiteralPath $agentLog) { $lines += @('', '=== Folder helper', ((Get-Content -LiteralPath $agentLog -Tail 80) -join "`n")) }
    $startLog = Join-Path (Get-VcrHome) 'start.log'
    if (Test-Path -LiteralPath $startLog) { $lines += @('', '=== Automatic starts that failed', ((Get-Content -LiteralPath $startLog -Tail 20) -join "`n")) }

    $file = Join-Path (Get-VcrHome) "diagnostics-$(Get-Date -Format 'yyyyMMdd-HHmmss').txt"
    [IO.File]::WriteAllText($file, (Protect-VcrText ($lines -join "`r`n")))
    Write-VcrOk "Saved to $file"
    Write-VcrStep 'Passwords and keys are removed. Look through it before you share it.'
    if ($script:VcrIsWindows -and -not $script:VcrNonInteractive) { Start-Process notepad.exe "`"$file`"" | Out-Null }
}
