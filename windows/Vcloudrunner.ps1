<#
.SYNOPSIS
    Installs, starts and looks after Vcloudrunner on this computer.
.DESCRIPTION
    Double-click Vcloudrunner.cmd instead of starting this file. Every action can be repeated
    safely and keeps applications, databases and settings.
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('menu', 'install', 'start', 'stop', 'restart', 'open', 'check', 'repair', 'diagnostics', 'update', 'autostart-on', 'autostart-off', 'network-on', 'network-off', 'internet-on', 'internet-off', 'https-on', 'https-off', 'password', 'back', 'uninstall', 'finish-update')]
    [string]$Action = 'menu',
    [switch]$NoBrowser,
    [switch]$NonInteractive,
    # For the end-to-end tests, which take the place of the folder helper.
    [switch]$NoHelper
)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$script:VcrNoBrowser = [bool]$NoBrowser
$script:VcrNonInteractive = [bool]$NonInteractive
$script:VcrNoHelper = [bool]$NoHelper

foreach ($file in @('Core', 'Config', 'Checks', 'Platform', 'Update', 'Integration', 'Account')) { . (Join-Path $PSScriptRoot "lib/$file.ps1") }
if ($script:VcrIsWindows) { Add-VcrDockerToPath (Get-VcrDockerFolders) }

function Install-Vcr {
    Write-VcrTitle 'Checking this computer'
    $checks = Get-VcrChecks $true
    Show-VcrChecks $checks
    # A stopped engine or a busy port is handled while starting.
    $blocking = @($checks | Where-Object { $_.Status -eq 'failed' -and $_.Id -notin @('engine', 'ports') })
    if ($blocking.Count -gt 0) {
        foreach ($check in $blocking) {
            if ($check.Link -and $script:VcrIsWindows -and (Confirm-Vcr "  Open the official page about $($check.Title)?" $true)) { Start-Process $check.Link | Out-Null }
        }
        Stop-WithProblem 'This computer is not ready yet.' 'Follow the steps above, then open Vcloudrunner again.'
    }
    Start-Vcr
    Install-VcrShortcuts
    Open-VcrDashboard
    if ($script:VcrIsWindows -and -not (Test-VcrAutostart) -and (Confirm-Vcr '  Start Vcloudrunner by itself after you sign in to Windows?')) { Set-VcrAutostart $true }
}

function Set-VcrNetworkAccess([bool]$Enabled) {
    $config = Initialize-VcrConfig
    $config['VCR_NETWORK_BIND'] = $(if ($Enabled) { '0.0.0.0' } else { '127.0.0.1' })
    Save-VcrConfig $config
    if (Test-VcrProxyRunning) { Start-VcrServices }
    if ($Enabled) {
        Write-VcrOk 'Other devices on your home network can now open applications you set to "Home network".'
        Write-VcrStep 'All other applications, and the dashboard, stay on this computer only.'
        Write-VcrStep 'If a device cannot connect, set your Wi-Fi to "Private network" in Windows Settings, and'
        Write-VcrStep 'allow Docker Desktop when Windows Security asks. Vcloudrunner does not change these settings.'
    }
    else { Write-VcrOk 'Applications can only be opened on this computer.' }
}

function Test-VcrTunnelToken([string]$Token) {
    # The token is a small JSON text with an account, a tunnel and a secret, in Base64.
    if ($Token -notmatch '^[A-Za-z0-9+/_=-]{80,2000}$') { return $false }
    try {
        $text = $Token.Replace('-', '+').Replace('_', '/')
        $text = $text.PadRight($text.Length + (4 - $text.Length % 4) % 4, '=')
        $content = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($text))
        return ($content -match '"a"\s*:') -and ($content -match '"t"\s*:') -and ($content -match '"s"\s*:')
    }
    catch { return $false }
}

function Enable-VcrTunnel {
    $config = Initialize-VcrConfig
    Write-VcrTitle 'Internet access'
    Write-Host '  Only applications that you set to "Internet" in the dashboard are published.'
    Write-Host '  The dashboard, databases and all other applications stay private.'
    Write-Host ''
    Write-Host '  You need a tunnel at Cloudflare. The steps are in the dashboard: open a project, then Access.'
    if ($script:VcrNonInteractive) { $answer = [string]$env:VCR_TUNNEL_TOKEN }
    else { $answer = Read-Host '  Paste the token, or the whole install command that Cloudflare shows' }
    $token = @($answer -split '\s+' | Where-Object { Test-VcrTunnelToken $_ }) | Select-Object -First 1
    if (-not $token) { Stop-WithProblem 'That is not a tunnel token.' 'Copy the long text that starts with "ey" from the tunnel page at Cloudflare and try again.' }

    $config['CLOUDFLARED_TOKEN'] = $token
    Save-VcrConfig $config
    Start-Vcr
    Write-VcrOk 'The tunnel is starting. The dashboard shows under Access whether it is connected.'
}

function Disable-VcrTunnel {
    $config = Initialize-VcrConfig
    [void](Invoke-VcrCompose @('--profile', 'tunnel', 'rm', '--stop', '--force', 'cloudflared') 60)
    if ($config.Contains('CLOUDFLARED_TOKEN')) { $config.Remove('CLOUDFLARED_TOKEN') }
    Save-VcrConfig $config
    Write-VcrOk 'Nothing can be opened from the internet any more.'
    Write-VcrStep 'You can also delete the tunnel at Cloudflare.'
}

function Invoke-VcrAction([string]$Name) {
    switch ($Name) {
        'install' { Install-Vcr }
        'start' {
            if (Test-Path -LiteralPath (Get-VcrConfigPath)) { Start-Vcr; Open-VcrDashboard } else { Install-Vcr }
        }
        'stop' { Stop-Vcr }
        'restart' { Stop-Vcr; Start-Vcr; Open-VcrDashboard }
        'open' { Open-VcrDashboard }
        'check' {
            Write-VcrTitle 'Checking this computer'
            Show-VcrChecks (Get-VcrChecks)
            Write-VcrTitle 'Checking Vcloudrunner'
            if (-not (Test-Path -LiteralPath (Get-VcrConfigPath))) { Write-VcrNote 'Not installed yet. Choose "Install and start".'; return }
            [void](Show-VcrServiceStates)
            if (Test-VcrAgentRunning) { Write-VcrOk 'Folder helper' } else { Write-VcrProblem 'Folder helper is not running. Start Vcloudrunner to bring it back.' }
        }
        'repair' { Repair-Vcr; Install-VcrShortcuts }
        'diagnostics' { Save-VcrDiagnostics }
        'update' { Update-Vcr }
        'back' { Undo-VcrUpdate }
        # Started by the version before, right after it put this one into the program folder.
        'finish-update' { Complete-VcrUpdate }
        'autostart-on' { Set-VcrAutostart $true }
        'autostart-off' { Set-VcrAutostart $false }
        'network-on' { Set-VcrNetworkAccess $true }
        'network-off' { Set-VcrNetworkAccess $false }
        'internet-on' { Enable-VcrTunnel }
        'internet-off' { Disable-VcrTunnel }
        'https-on' { Set-VcrTrustedHttps $true }
        'https-off' { Set-VcrTrustedHttps $false }
        'password' { Set-VcrPassword }
        'uninstall' { Uninstall-Vcr }
    }
}

function Invoke-VcrSafely([string]$Name) {
    try { Invoke-VcrAction $Name; return $true }
    catch {
        $problem = $_.Exception
        while ($problem.InnerException -and $problem -isnot [VcrProblem]) { $problem = $problem.InnerException }
        Write-Host ''
        Write-VcrProblem $problem.Message
        $script:VcrLastProblem = @{ Message = $problem.Message; Place = $(if ($problem -is [VcrProblem]) { '' } else { "($($_.InvocationInfo.ScriptName):$($_.InvocationInfo.ScriptLineNumber))" }) }
        if ($problem -is [VcrProblem]) { Write-Host "            $($problem.Fix)" }
        else {
            Write-Host '            This was not expected. Choose Diagnostics to collect the details.'
            Write-Host "            ($($_.InvocationInfo.ScriptName):$($_.InvocationInfo.ScriptLineNumber))" -ForegroundColor DarkGray
        }
        return $false
    }
}

function Get-VcrMenu([bool]$Advanced) {
    # What people need comes first. Each entry is a text and the action behind it.
    if (-not (Test-Path -LiteralPath (Get-VcrConfigPath))) {
        return @(@('Install and start', 'install'), @('Check this computer', 'check'), @('Remove what is left of an earlier installation', 'uninstall'))
    }
    if ($Advanced) {
        $entries = @(
            @('Open the dashboard', 'open'), @('Check the installation', 'check'), @('Save diagnostic information', 'diagnostics'),
            @('Set a new password for the dashboard', 'password'),
            $(if (Test-VcrTrustedHttps) { , @('No longer trust secure addresses (https://...localhost)', 'https-off') } else { , @('Trust secure addresses (https://...localhost)', 'https-on') })
        )
        if (Read-VcrWayBack) { $entries += , @('Go back to the version before the last update', 'back') }
        return $entries + , @('Remove Vcloudrunner', 'uninstall')
    }
    $config = Read-VcrEnvFile (Get-VcrConfigPath)
    $network = $config.Contains('VCR_NETWORK_BIND') -and $config['VCR_NETWORK_BIND'] -eq '0.0.0.0'
    return @(
        @('Start and open the dashboard', 'start'), @('Stop', 'stop'), @('Restart', 'restart'),
        @('Update: get the newest version', 'update'), @('Repair: when something does not work', 'repair'),
        $(if ($network) { , @('Home network is on: turn it off', 'network-off') } else { , @('Home network: let other devices open chosen applications', 'network-on') }),
        $(if ($config.Contains('CLOUDFLARED_TOKEN')) { , @('Internet access is on: turn it off', 'internet-off') } else { , @('Internet access: publish chosen applications through Cloudflare', 'internet-on') }),
        $(if (Test-VcrAutostart) { , @('Automatic start is on: turn it off', 'autostart-off') } else { , @('Start automatically after signing in', 'autostart-on') })
    )
}

function Show-VcrMenu {
    $advanced = $false
    while ($true) {
        $entries = @(Get-VcrMenu $advanced)
        $installed = Test-Path -LiteralPath (Get-VcrConfigPath)
        Write-VcrTitle $(if ($advanced) { 'Vcloudrunner, advanced' } else { 'Vcloudrunner' })
        for ($index = 0; $index -lt $entries.Count; $index++) { Write-Host "  $($index + 1)  $($entries[$index][0])" }
        if ($installed -and -not $advanced) { Write-Host "  $($entries.Count + 1)  Advanced" }
        Write-Host $(if ($advanced) { '  0  Back' } else { '  0  Close this window' })
        $choice = (Read-Host '  Your choice').Trim().ToLowerInvariant()
        if ($choice -eq '0' -or $choice -eq 'exit') { if ($advanced) { $advanced = $false; continue } else { return } }
        $number = 0
        # The words worked before there was a menu entry for them.
        if ($choice -in @('back', 'uninstall')) { [void](Invoke-VcrSafely $choice) }
        elseif (-not [int]::TryParse($choice, [ref]$number)) { continue }
        elseif ($number -ge 1 -and $number -le $entries.Count) { [void](Invoke-VcrSafely $entries[$number - 1][1]) }
        elseif ($installed -and -not $advanced -and $number -eq $entries.Count + 1) { $advanced = $true }
    }
}

if ($Action -eq 'menu') { Show-VcrMenu; exit 0 }

$succeeded = Invoke-VcrSafely $Action
if (-not $succeeded -and $NonInteractive -and $Action -eq 'start') { Send-VcrStartProblem $script:VcrLastProblem.Message $script:VcrLastProblem.Place }
if (-not $NonInteractive -and $script:VcrIsWindows -and $Action -ne 'finish-update') {
    if (-not $succeeded) { [void](Read-Host '  Press Enter to close') }
    elseif ($Action -in @('check', 'stop', 'repair', 'update', 'back', 'diagnostics', 'uninstall', 'autostart-on')) { [void](Read-Host '  Press Enter to close') }
}
# 2 tells Vcloudrunner.cmd that the person has already seen the explanation.
exit $(if ($succeeded) { 0 } else { 2 })
