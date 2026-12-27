# Folder helper, shortcuts, automatic start and removal.

function Get-VcrAgentStatePath { return Join-Path (Get-VcrHome) 'agent.pid' }

function Get-VcrAgentProcess {
    $path = Get-VcrAgentStatePath
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $parts = ([IO.File]::ReadAllText($path)).Trim().Split('|')
    if ($parts.Count -ne 2) { return $null }
    $process = Get-Process -Id ([int]$parts[0]) -ErrorAction SilentlyContinue
    if (-not $process) { return $null }
    # Windows reuses process numbers, so the start time has to match as well. It is hidden for
    # processes of Windows itself, which can get the number of the helper after a restart.
    $started = $process.StartTime
    if ($null -eq $started -or [Math]::Abs($started.ToUniversalTime().Ticks - [long]$parts[1]) -gt 20000000) { return $null }
    return $process
}

function Test-VcrAgentRunning { return $null -ne (Get-VcrAgentProcess) }

function Start-VcrAgent {
    # The helper opens the folder window, so it has to run in the desktop session of the user.
    if ($script:VcrNoHelper -or (Test-VcrAgentRunning)) { return }
    $script = Join-Path $script:VcrRoot 'windows/agent/Start-FolderHelper.ps1'
    $shell = (Get-Process -Id $PID).Path
    $arguments = @('-NoLogo', '-NoProfile')
    if ($script:VcrIsWindows) { $arguments += @('-Sta', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass') }
    $arguments += @('-File', $script, '-HomePath', (Get-VcrHome))
    $options = @{ FilePath = $shell; ArgumentList = (($arguments | ForEach-Object { ConvertTo-VcrArgument $_ }) -join ' '); PassThru = $true }
    if ($script:VcrIsWindows) { $options['WindowStyle'] = 'Hidden' }
    else {
        $options['RedirectStandardOutput'] = Join-Path (Get-VcrHome) 'agent.out'
        $options['RedirectStandardError'] = Join-Path (Get-VcrHome) 'agent.err'
    }
    $process = Start-Process @options
    Start-Sleep -Milliseconds 400
    if ($process.HasExited) { Write-VcrNote "The folder helper stopped right away. Details: $(Join-Path (Get-VcrHome) 'agent.log')"; return }
    [IO.File]::WriteAllText((Get-VcrAgentStatePath), "$($process.Id)|$($process.StartTime.ToUniversalTime().Ticks)")
}

function Stop-VcrAgent {
    $process = Get-VcrAgentProcess
    if ($process) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
        [void]$process.WaitForExit(5000)
    }
    Remove-Item -LiteralPath (Get-VcrAgentStatePath) -Force -ErrorAction SilentlyContinue
}

function New-VcrShortcut([string]$Path, [string]$Action, [string]$Description, [bool]$Hidden) {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($Path)
    $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $window = $(if ($Hidden) { '-WindowStyle Hidden ' } else { '' })
    $shortcut.Arguments = "-NoLogo -NoProfile -ExecutionPolicy Bypass $window-File `"$(Join-Path $script:VcrRoot 'windows\Vcloudrunner.ps1')`" $Action"
    $shortcut.WorkingDirectory = $script:VcrRoot
    $shortcut.Description = $Description
    if ($Hidden) { $shortcut.WindowStyle = 7 }
    $shortcut.IconLocation = "$env:SystemRoot\System32\imageres.dll,20"
    $shortcut.Save()
}

function Get-VcrStartMenuFolder { return Join-Path ([Environment]::GetFolderPath('Programs')) 'Vcloudrunner' }
function Get-VcrStartupShortcut { return Join-Path ([Environment]::GetFolderPath('Startup')) 'Vcloudrunner.lnk' }

function Install-VcrShortcuts {
    if (-not $script:VcrIsWindows) { return }
    $folder = Get-VcrStartMenuFolder
    if (-not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Path $folder | Out-Null }
    $entries = @(
        @('Vcloudrunner', 'start', 'Start Vcloudrunner and open the dashboard'),
        @('Stop Vcloudrunner', 'stop', 'Stop Vcloudrunner and all applications'),
        @('Restart Vcloudrunner', 'restart', 'Restart Vcloudrunner'),
        @('Vcloudrunner - More actions', 'menu', 'Check, repair, update and other actions')
    )
    foreach ($entry in $entries) { New-VcrShortcut (Join-Path $folder "$($entry[0]).lnk") $entry[1] $entry[2] $false }
    New-VcrShortcut (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Vcloudrunner.lnk') 'start' 'Start Vcloudrunner and open the dashboard' $false
    Write-VcrOk 'Shortcuts are on the desktop and in the Start menu'
}

function Set-VcrAutostart([bool]$Enabled) {
    if (-not $script:VcrIsWindows) { Write-VcrNote 'Automatic start is only available on Windows.'; return }
    $path = Get-VcrStartupShortcut
    if (-not $Enabled) {
        Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        Write-VcrOk 'Vcloudrunner no longer starts by itself.'
        return
    }
    # Nobody sees this window, so a question in it would wait forever.
    New-VcrShortcut $path 'start -NoBrowser -NonInteractive' 'Start Vcloudrunner after signing in' $true
    Write-VcrOk 'Vcloudrunner starts after you sign in to Windows.'
    Write-Host ''
    Write-Host '  Good to know:'
    Write-Host '  - Docker Desktop belongs to your Windows account, so nothing runs before you sign in.'
    Write-Host '    After a restart or a Windows update, sign in once to bring your applications back.'
    Write-Host '  - While the laptop sleeps, applications cannot be reached. To keep it awake with the lid'
    Write-Host '    closed, see Settings > System > Power. Vcloudrunner does not change this for you.'
}

function Send-VcrStartProblem([string]$Message, [string]$Place) {
    # The automatic start has no window, so without this nobody would learn that it failed.
    try { [IO.File]::AppendAllText((Join-Path (Get-VcrHome) 'start.log'), "$(Get-Date -Format s) $Message $Place`r`n") } catch { }
    if (-not $script:VcrIsWindows) { return }
    try {
        $source = [IO.File]::ReadAllText((Join-Path $script:VcrRoot 'windows/agent/FolderHelper.cs'))
        Add-Type -IgnoreWarnings -TypeDefinition ("#define WINDOWS_DESKTOP`n" + $source) -ReferencedAssemblies @('System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll')
        # The settings may be what is broken.
        $address = $(try { Get-VcrDashboardUrl } catch { 'http://localhost:8000' })
        [Vcloudrunner.Notifications]::Send('Vcloudrunner did not start by itself', "$Message Double-click Vcloudrunner on the desktop to try again.", $address)
    }
    catch { }
}

function Test-VcrAutostart { return $script:VcrIsWindows -and (Test-Path -LiteralPath (Get-VcrStartupShortcut)) }

function Edit-VcrTrustedCertificates([string]$AddFile) {
    # Uses the certificate store of the current user only. Windows itself asks for confirmation,
    # which it cannot do for Import-Certificate and Remove-Item. Returns false when it is declined.
    $store = New-Object Security.Cryptography.X509Certificates.X509Store('Root', 'CurrentUser')
    $store.Open('ReadWrite')
    try {
        if ($AddFile) {
            $certificate = New-Object Security.Cryptography.X509Certificates.X509Certificate2($AddFile)
            if ($store.Certificates.Find('FindByThumbprint', $certificate.Thumbprint, $false).Count -eq 0) { $store.Add($certificate) }
        }
        else {
            foreach ($certificate in @($store.Certificates | Where-Object { $_.Subject -like '*Vcloudrunner on this computer*' })) { $store.Remove($certificate) }
        }
        return $true
    }
    catch [Security.Cryptography.CryptographicException] { return $false }
    finally { $store.Close() }
}

function Test-VcrTrustedHttps {
    return $script:VcrIsWindows -and @(Get-ChildItem Cert:\CurrentUser\Root | Where-Object { $_.Subject -like '*Vcloudrunner on this computer*' }).Count -gt 0
}

function Set-VcrTrustedHttps([bool]$Enabled) {
    if (-not $Enabled) {
        if ($script:VcrIsWindows -and -not (Edit-VcrTrustedCertificates)) {
            Write-VcrNote 'Windows still trusts the certificates of Vcloudrunner, because the removal was not confirmed.'
            Write-VcrStep 'To remove them, choose Yes in the warning of Windows. It may be behind other windows.'
            return
        }
        Write-VcrOk 'Browsers no longer trust the certificates of Vcloudrunner.'
        return
    }

    $file = Join-Path (Get-VcrHome) 'secure-addresses.crt'
    $copy = Invoke-VcrCompose @('cp', 'caddy:/data/caddy/pki/authorities/local/root.crt', $file) 60
    if ($copy.ExitCode -ne 0) { Stop-WithProblem 'There is no certificate yet.' 'Turn on HTTPS for an application in the dashboard under Access first, then try again.' }
    if (-not $script:VcrIsWindows) { Write-VcrOk "Saved to $file"; return }

    Write-Host '  Vcloudrunner creates certificates for addresses such as https://shop.localhost.'
    Write-Host '  Windows now asks whether you trust the certificate authority of this installation.'
    Write-Host '  Its key never leaves this computer. Only confirm it if you started this action yourself.'
    if (-not (Confirm-Vcr '  Continue?' $true)) { return }
    if (-not (Edit-VcrTrustedCertificates $file)) { Stop-WithProblem 'Windows did not accept the certificate.' 'Try again and choose Yes in the security warning of Windows. It may be behind other windows.' }
    Write-VcrOk 'Chrome and Edge accept the secure addresses after a restart of the browser.'
    Write-VcrStep 'Firefox keeps its own list: import the same file under Settings > Privacy > View certificates.'
    Write-VcrStep $file
}

function Get-VcrDockerList([string[]]$Arguments) {
    $result = Invoke-VcrTool 'docker' $Arguments
    # No answer is not the same as nothing there.
    if ($result.ExitCode -ne 0) { Stop-WithProblem 'Docker does not answer, so not everything could be removed.' 'Restart Docker Desktop and choose Uninstall again.' }
    return @($result.Output -split "`r?`n" | Where-Object { $_ })
}

function Uninstall-Vcr {
    Write-VcrTitle 'Removing Vcloudrunner'
    Write-Host '  This removes the services, shortcuts and hosted applications from Docker.'
    Write-Host '  Your original project folders are never touched.'
    if (-not (Confirm-Vcr '  Continue?')) { return }

    Start-VcrDockerDesktop
    Stop-VcrAgent
    if ($script:VcrIsWindows) {
        Remove-Item -LiteralPath (Get-VcrStartMenuFolder) -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath (Get-VcrStartupShortcut) -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Vcloudrunner.lnk') -Force -ErrorAction SilentlyContinue
        # The name under which Windows shows notifications.
        Remove-Item -LiteralPath 'HKCU:\Software\Classes\AppUserModelId\Vcloudrunner' -Recurse -Force -ErrorAction SilentlyContinue
    }

    if ($script:VcrIsWindows) { Set-VcrTrustedHttps $false }

    # Asked before anything is removed, and only an exact answer deletes data.
    $deleteData = $false
    if (-not $script:VcrNonInteractive) {
        Write-Host ''
        Write-Host '  Databases, uploaded files and settings are kept unless you type DELETE.'
        $deleteData = (Read-Host '  Type DELETE to erase them for good, or press Enter to keep them') -ceq 'DELETE'
    }

    # Found by their labels and not through the settings: those may be lost, and then Docker Compose refuses.
    # The platform goes first, or it would take note of every application that disappears.
    $platform = "label=com.docker.compose.project=$($script:VcrComposeProject)"
    $applications = 'label=vcloudrunner.managed=true'
    foreach ($label in @($platform, $applications)) {
        $containers = @(Get-VcrDockerList @('ps', '--all', '--quiet', '--filter', $label))
        if ($containers.Count -eq 0) { continue }
        [void](Invoke-VcrTool 'docker' (@('stop', '--timeout', '30') + $containers) 240)
        [void](Invoke-VcrTool 'docker' (@('rm', '--force') + $containers) 180)
    }
    # The rules that kept applications out of the home network. Without the image they were never made.
    [void](Invoke-VcrTool 'docker' @('run', '--rm', '--pull', 'never', '--network', 'host', '--cap-drop', 'ALL', '--cap-add', 'NET_ADMIN', 'vcloudrunner-platform/worker', 'nft', 'delete', 'table', 'inet', 'vcloudrunner') 60)
    foreach ($label in @($platform, $applications)) {
        $networks = @(Get-VcrDockerList @('network', 'ls', '--quiet', '--filter', $label))
        if ($networks.Count -gt 0) { [void](Invoke-VcrTool 'docker' (@('network', 'rm') + $networks) 60) }
    }
    $left = @(@($platform, $applications) | ForEach-Object { Get-VcrDockerList @('ps', '--all', '--format', '{{.Names}}', '--filter', $_) })

    if ($deleteData) {
        $volumes = @(@($platform, $applications) | ForEach-Object { Get-VcrDockerList @('volume', 'ls', '--quiet', '--filter', $_) } | Sort-Object -Unique)
        if ($volumes.Count -gt 0) { [void](Invoke-VcrTool 'docker' (@('volume', 'rm') + $volumes) 60) }
        $left += @(@($platform, $applications) | ForEach-Object { Get-VcrDockerList @('volume', 'ls', '--quiet', '--filter', $_) } | Sort-Object -Unique)
        # Several gigabytes that nothing else uses: the platform itself and the versions it built.
        $images = @(@(Get-VcrDockerList @('image', 'ls', '--quiet', '--filter', $applications)) + @(Get-VcrDockerList @('image', 'ls', '--quiet', 'vcloudrunner-platform/*')) | Sort-Object -Unique)
        if ($images.Count -gt 0) { [void](Invoke-VcrTool 'docker' (@('image', 'rm', '--force') + $images) 300) }
    }
    # The settings stay until everything is gone: without them, data that is left could never be read again.
    if ($left.Count -gt 0) { Stop-WithProblem "Not everything could be removed: $(($left | Select-Object -First 5) -join ', ')" 'Restart Docker Desktop and choose Uninstall again.' }
    if ($deleteData) {
        Remove-Item -LiteralPath (Get-VcrHome) -Recurse -Force -ErrorAction SilentlyContinue
        Write-VcrOk 'Removed, including all data. You can delete the program folder now.'
        Write-VcrStep 'Backups that were copied to a folder of yours are still there.'
        return
    }
    Write-VcrOk 'Removed. Data and settings are kept, so installing again brings everything back.'
    Write-VcrStep "Settings: $(Get-VcrHome)"
}
