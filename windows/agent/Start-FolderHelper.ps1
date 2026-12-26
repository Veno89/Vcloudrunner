<#
.SYNOPSIS
    Runs the Vcloudrunner folder helper. Started and stopped by Vcloudrunner.ps1.
.DESCRIPTION
    The helper asks the platform on this computer for work. It opens the Windows folder window when
    you choose a project folder, and sends a copy of folders you chose. It does not listen for
    connections, and it refuses folders that were not chosen in that window. Questions to the assistant
    are answered by the Claude Code program of the person. It may work in a copy of a project folder.
    The folder itself is only changed after the person confirmed the changes, or when they choose Update
    and there are new commits in its online repository.
#>
param([Parameter(Mandatory = $true)][string]$HomePath)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$log = Join-Path $HomePath 'agent.log'

try {
    if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 1MB) { Move-Item -LiteralPath $log -Destination "$log.old" -Force }
    $source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'FolderHelper.cs'))
    if ([Environment]::OSVersion.Platform -eq 'Win32NT') {
        # The folder window only exists on Windows. The definition has to be the first line.
        Add-Type -IgnoreWarnings -TypeDefinition ("#define WINDOWS_DESKTOP`n" + $source) -ReferencedAssemblies @('System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll')
    }
    else { Add-Type -IgnoreWarnings -TypeDefinition $source }
    $config = @{}
    foreach ($line in [IO.File]::ReadAllLines((Join-Path $HomePath 'vcloudrunner.env'))) {
        if ($line -match '^([A-Z_]+)=(.*)$') { $config[$Matches[1]] = $Matches[2] }
    }
    [Vcloudrunner.FolderHelper]::Run("http://127.0.0.1:$($config['VCR_DASHBOARD_PORT'])", $config['HOST_AGENT_TOKEN'], $HomePath, $PSScriptRoot)
}
catch {
    [IO.File]::AppendAllText($log, "$(Get-Date -Format s) stopped: $($_.Exception.Message)`r`n")
    exit 1
}
