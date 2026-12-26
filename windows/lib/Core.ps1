# Shared helpers. Files in this folder are plain ASCII, because Windows PowerShell 5.1 reads
# scripts without a byte order mark in the local code page.

$script:VcrRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$script:VcrIsWindows = [Environment]::OSVersion.Platform -eq 'Win32NT'
$script:VcrComposeProject = 'vcloudrunner'

function Get-VcrHome {
    # Outside the program folder, so settings survive updates and a moved or replaced download.
    if ($env:VCR_HOME) { $path = $env:VCR_HOME }
    elseif ($env:LOCALAPPDATA) { $path = Join-Path $env:LOCALAPPDATA 'Vcloudrunner' }
    else { $path = Join-Path $HOME '.vcloudrunner' }
    if (-not (Test-Path -LiteralPath $path)) { New-Item -ItemType Directory -Path $path -Force | Out-Null }
    return $path
}

function Write-VcrTitle([string]$Text) { Write-Host ''; Write-Host $Text -ForegroundColor Cyan }
function Write-VcrOk([string]$Text) { Write-Host '  [OK]      ' -ForegroundColor Green -NoNewline; Write-Host $Text }
function Write-VcrNote([string]$Text) { Write-Host '  [NOTE]    ' -ForegroundColor Yellow -NoNewline; Write-Host $Text }
function Write-VcrProblem([string]$Text) { Write-Host '  [PROBLEM] ' -ForegroundColor Red -NoNewline; Write-Host $Text }
function Write-VcrStep([string]$Text) { Write-Host "  $Text" -ForegroundColor Gray }

# An error a person can act on. Everything else is unexpected and shown with technical details.
class VcrProblem : System.Exception {
    [string]$Fix
    VcrProblem([string]$message, [string]$fix) : base($message) { $this.Fix = $fix }
}

function Stop-WithProblem([string]$Message, [string]$Fix) { throw [VcrProblem]::new($Message, $Fix) }

function ConvertTo-VcrArgument([string]$Value) {
    # Quoting rules of the Microsoft C runtime, for paths with spaces, quotes and trailing slashes.
    if ($Value -ne '' -and $Value -notmatch '[\s"]') { return $Value }
    return '"' + (($Value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}

function Invoke-VcrTool {
    # Runs a program hidden and returns its exit code and output, without PowerShell turning
    # messages on the error stream into failures.
    # InputText is plain ASCII and reaches the program on its input, where nobody else can read it.
    param([string]$File, [string[]]$Arguments = @(), [int]$TimeoutSeconds = 60, [string]$InputText = '')

    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $File
    $info.Arguments = (($Arguments | ForEach-Object { ConvertTo-VcrArgument $_ }) -join ' ')
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.RedirectStandardInput = $InputText -ne ''
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    $info.StandardErrorEncoding = [Text.Encoding]::UTF8

    if ($InputText -ne '') {
        # Where the console uses UTF-8, .NET would put an invisible mark in front of the input.
        try { if ([Console]::InputEncoding.GetPreamble().Length -gt 0) { [Console]::InputEncoding = New-Object Text.UTF8Encoding($false) } } catch { $null = $_ }
    }
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $info
    try { [void]$process.Start() }
    catch { return [pscustomobject]@{ ExitCode = -1; Output = ''; ErrorOutput = $_.Exception.Message; TimedOut = $false; Missing = $true } }

    $output = $process.StandardOutput.ReadToEndAsync()
    $errors = $process.StandardError.ReadToEndAsync()
    if ($InputText -ne '') {
        $bytes = [Text.Encoding]::ASCII.GetBytes($InputText)
        # A program that ended early has closed its input. Its exit code tells what happened.
        try { $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length); $process.StandardInput.Close() } catch { $null = $_ }
    }
    $finished = $process.WaitForExit($TimeoutSeconds * 1000)
    if (-not $finished) { try { $process.Kill() } catch { $null = $_ } }
    else { $process.WaitForExit() }
    [void]$output.Wait(3000)
    [void]$errors.Wait(3000)

    return [pscustomobject]@{
        ExitCode    = $(if ($finished) { $process.ExitCode } else { -2 })
        Output      = $(if ($output.IsCompleted) { $output.Result } else { '' })
        ErrorOutput = $(if ($errors.IsCompleted) { $errors.Result } else { '' })
        TimedOut    = -not $finished
        Missing     = $false
    }
}

function Write-VcrFile([string]$Path, [string]$Text) {
    # UTF-8 without a byte order mark, written completely or not at all.
    $temporary = "$Path.new"
    [IO.File]::WriteAllText($temporary, $Text, (New-Object Text.UTF8Encoding($false)))
    if (Test-Path -LiteralPath $Path) { [IO.File]::Replace($temporary, $Path, "$Path.bak") }
    else { [IO.File]::Move($temporary, $Path) }
}

function Protect-VcrFile([string]$Path) {
    # Only the current user (and Windows itself) may read secrets.
    if ($script:VcrIsWindows) {
        $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $result = Invoke-VcrTool 'icacls.exe' @($Path, '/inheritance:r', '/grant:r', "*${user}:F", '*S-1-5-18:F', '*S-1-5-32-544:F')
    }
    else { $result = Invoke-VcrTool 'chmod' @('600', $Path) }
    if ($result.ExitCode -ne 0) { Write-VcrNote "Could not restrict access to $Path" }
}

function Confirm-Vcr([string]$Question, [bool]$Default = $false) {
    if ($script:VcrNonInteractive) { return $Default }
    $hint = $(if ($Default) { 'Y/n' } else { 'y/N' })
    $answer = (Read-Host "$Question [$hint]").Trim()
    if ($answer -eq '') { return $Default }
    return $answer -match '^(y|yes|j|ja)$'
}
