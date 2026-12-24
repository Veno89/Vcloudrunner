<#
.SYNOPSIS
    Tests the parts of the launcher and the folder helper that only exist on Windows.
.DESCRIPTION
    Needs Windows PowerShell 5.1 and nothing else: no Docker, no installation. Works in temporary
    folders and changes no settings. Start it with: npm run test:windows
#>
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$work = Join-Path ([IO.Path]::GetTempPath()) "vcr-test-$([Guid]::NewGuid().ToString('N'))"
[void][IO.Directory]::CreateDirectory($work)
$env:VCR_HOME = Join-Path $work 'home'
$script:failures = 0

function Assert-Equal($Actual, $Expected, [string]$What) {
    if ("$Actual" -cne "$Expected") { throw "$What`: expected '$Expected', got '$Actual'" }
}

function Test-Case([string]$Name, [scriptblock]$Body) {
    try { & $Body; Write-Host "ok    $Name" }
    catch {
        $script:failures++
        Write-Host "FAIL  $Name`: $($_.Exception.Message)" -ForegroundColor Red
        # GitHub shows this beside the result, where nobody has to open the log.
        if ($env:GITHUB_ACTIONS) { Write-Host "::error::$Name`: $($_.Exception.Message)" }
    }
}

foreach ($file in @('Core', 'Config', 'Checks', 'Platform', 'Integration', 'Account')) { . (Join-Path $root "windows/lib/$file.ps1") }

Test-Case 'the scripts are plain ASCII and valid for Windows PowerShell' {
    $files = @(Get-ChildItem -LiteralPath (Join-Path $root 'windows') -Recurse -File) + (Get-Item -LiteralPath (Join-Path $root 'Vcloudrunner.cmd'))
    foreach ($file in $files) {
        if ([regex]::IsMatch([IO.File]::ReadAllText($file.FullName), '[^\x00-\x7F]')) { throw "$($file.Name) contains other characters" }
        if ($file.Extension -ne '.ps1') { continue }
        $errors = $null
        [void][Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$null, [ref]$errors)
        if ($errors) { throw "$($file.Name): $($errors[0].Message)" }
    }
}

Test-Case 'arguments arrive unchanged at another program' {
    foreach ($value in @('plain', 'two words', 'C:\with space\', 'say "hi"', 'back\"slash')) {
        $code = '[Console]::Out.Write($args[0])'
        $script = Join-Path $work 'echo.ps1'
        [IO.File]::WriteAllText($script, $code)
        $result = Invoke-VcrTool 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script, $value)
        Assert-Equal $result.Output $value 'the argument'
    }
}

Test-Case 'a new password arrives unchanged, on the input and not in the arguments' {
    $password = 'r' + [char]0xE4 + 'ksm' + [char]0xF6 + 'rg' + [char]0xE5 + 's "&" $1 \'
    $secret = New-Object Security.SecureString
    $password.ToCharArray() | ForEach-Object { $secret.AppendChar($_) }
    Assert-Equal (ConvertFrom-VcrSecret $secret) $password 'the typed password'

    $script = Join-Path $work 'input.ps1'
    [IO.File]::WriteAllText($script, '[Console]::Out.Write([Console]::In.ReadToEnd())')
    $received = (Invoke-VcrTool 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script) 60 (ConvertTo-VcrPasswordInput 'me@example.com' $password)).Output
    $content = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($received)) | ConvertFrom-Json
    Assert-Equal $content.password $password 'the received password'
    Assert-Equal $content.email 'me@example.com' 'the received address'
}

Test-Case 'a new password follows the rules of the dashboard' {
    Assert-Equal (Get-VcrPasswordProblem 'long enough' 'long enough') '' 'a good password'
    foreach ($pair in @(@('short', 'short'), @(('x' * 129), ('x' * 129)), @('long enough', 'Long enough'))) {
        if (-not (Get-VcrPasswordProblem $pair[0] $pair[1])) { throw 'a wrong password was accepted' }
    }
}

Test-Case 'the settings file is only readable for this account, administrators and Windows' {
    $path = Join-Path $work 'secret.env'
    Write-VcrFile $path "A=1`n"
    Protect-VcrFile $path
    # Not Get-Acl: a start from PowerShell 7 leaves modules in the way that this version cannot load.
    $rules = @([IO.File]::GetAccessControl($path).GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object { $_.IdentityReference.Value } | Sort-Object)
    $expected = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544') | Sort-Object
    Assert-Equal ($rules -join ' ') ($expected -join ' ') 'who may read it'
    Write-VcrFile $path "A=2`n"
    Assert-Equal (Read-VcrEnvFile $path)['A'] '2' 'the new content'
}

Test-Case 'a port that another program uses is not free' {
    $listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    try { Assert-Equal (Test-VcrPortFree $port) $false 'the port' } finally { $listener.Stop() }
    Assert-Equal (Test-VcrPortFree $port) $true 'the port afterwards'
    # Only a program that listens makes Windows ask about the firewall.
    if ((Get-Command Test-VcrPortFree).Definition -match 'TcpListener|\.Listen\(') { throw 'the check must not listen' }
}

Test-Case 'Windows and WSL are recognised' {
    Assert-Equal (Test-VcrWindowsVersion).Id 'windows' 'the check'
    if ((Test-VcrWsl).Detail -match "`0") { throw 'the version of WSL is not readable' }
}

Test-Case 'Docker Desktop is found in the folder of one user, also right after its installation' {
    $folder = Join-Path $work 'DockerDesktop'
    [void][IO.Directory]::CreateDirectory("$folder\resources\bin")
    [IO.File]::WriteAllText("$folder\resources\bin\docker.exe", '')
    $before = $env:Path
    try {
        # Nothing is found here at first. Servers have a docker.exe in the folder of Windows itself.
        $env:Path = $work
        Add-VcrDockerToPath @((Join-Path $work 'nothing here'), $folder)
        Assert-Equal (Get-Command 'docker.exe').Source "$folder\resources\bin\docker.exe" 'the program that is found'
        $once = $env:Path
        Add-VcrDockerToPath @($folder)
        Assert-Equal $env:Path $once 'the search path after a second call'
    }
    finally { $env:Path = $before }
    Assert-Equal @(Get-VcrDockerFolders).Count 2 'the known folders'
}

Test-Case 'a closed Docker Desktop is not a problem while starting' {
    Assert-Equal (Test-VcrDockerEngine $null $true).Status 'skipped' 'while starting'
    Assert-Equal (Test-VcrDockerEngine $null).Status 'failed' 'in the check'
}

Test-Case 'a process number that Windows gave to another program is not the folder helper' {
    [void][IO.Directory]::CreateDirectory((Get-VcrHome))
    $path = Get-VcrAgentStatePath
    $own = (Get-Process -Id $PID).StartTime.ToUniversalTime().Ticks
    [IO.File]::WriteAllText($path, "$PID|$own")
    Assert-Equal (Test-VcrAgentRunning) $true 'the right process'
    [IO.File]::WriteAllText($path, "$PID|$($own - 600000000)")
    Assert-Equal (Test-VcrAgentRunning) $false 'the same number with another start time'
    # Windows does not tell when some of its own processes started. Number 0 is always one of them.
    Assert-Equal ($null -eq (Get-Process -Id 0).StartTime) $true 'the start time is hidden'
    [IO.File]::WriteAllText($path, "0|$own")
    Assert-Equal (Test-VcrAgentRunning) $false 'a process of Windows'
    [IO.File]::Delete($path)
}

# ---- Folder helper ----

$source = [IO.File]::ReadAllText((Join-Path $root 'windows/agent/FolderHelper.cs'))
Test-Case 'the folder helper compiles' {
    Add-Type -IgnoreWarnings -TypeDefinition ("#define WINDOWS_DESKTOP`n" + $source) -ReferencedAssemblies @('System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll')
}

Test-Case 'files with long and international names are copied' {
    # The compiled program stands for a computer on which Windows does not allow long paths, which
    # is the standard. This computer may allow them.
    $folder = Join-Path $work ("Min r" + [char]0xE4 + "ksm" + [char]0xF6 + "rg" + [char]0xE5 + "s & co")
    $deep = $folder
    1..6 | ForEach-Object { $deep = "$deep\a-folder-with-a-rather-long-name-number-$_" }
    [void][IO.Directory]::CreateDirectory("\\?\$deep")
    [IO.File]::WriteAllText("\\?\$deep\deep.txt", 'x')
    [IO.File]::WriteAllText("$folder\index.html", 'x')

    $code = 'using System; [assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")] class Program { static void Main(string[] a) {' +
        ' var tar = new Vcloudrunner.TarWriter(new System.IO.MemoryStream()); int read = 0;' +
        ' foreach (var file in new Vcloudrunner.FolderScan(a[0], 100, 1000000).Files) if (tar.TryAdd(file)) read++; Console.Write(read); } }'
    [IO.File]::WriteAllText("$work\scan.cs", $code)
    $compiler = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
    $built = Invoke-VcrTool $compiler @('/nologo', "/out:$work\scan.exe", "$work\scan.cs", (Join-Path $root 'windows/agent/FolderHelper.cs'))
    if ($built.ExitCode -ne 0) { throw $built.Output }
    Assert-Equal (Invoke-VcrTool "$work\scan.exe" @($folder)).Output '2' 'copied files'
    [IO.Directory]::Delete("\\?\$folder", $true)
}

Test-Case 'links are not followed, and private files stay behind' {
    $folder = Join-Path $work 'project'
    $outside = Join-Path $work 'outside'
    foreach ($path in @($folder, $outside, "$folder\node_modules")) { [void][IO.Directory]::CreateDirectory($path) }
    foreach ($path in @("$folder\index.html", "$folder\key.pem", "$folder\node_modules\x.js", "$outside\secret.txt")) { [IO.File]::WriteAllText($path, 'x') }
    [void](New-Item -ItemType Junction -Path "$folder\link" -Value $outside)
    $scan = New-Object Vcloudrunner.FolderScan $folder, 100, 1000000
    Assert-Equal (($scan.Files | ForEach-Object { $_.Name }) -join ' ') 'index.html' 'the copied files'
    Assert-Equal $scan.Withheld 1 'private files'
    [IO.Directory]::Delete("$folder\link")
}

Test-Case 'whole drives and folders of Windows are refused' {
    $check = [Vcloudrunner.FolderHelper].GetMethod('CheckFolder', [Reflection.BindingFlags]'NonPublic, Static')
    foreach ($path in @("$env:SystemDrive\", $env:USERPROFILE, $env:SystemRoot, $env:ProgramFiles)) {
        try { [void]$check.Invoke($null, @($path)); $code = 'accepted' } catch { $code = $_.Exception.GetBaseException().Code }
        Assert-Equal $code 'FOLDER_NOT_ALLOWED' $path
    }
    try { [void]$check.Invoke($null, @("$work\gone")); $code = 'accepted' } catch { $code = $_.Exception.GetBaseException().Code }
    Assert-Equal $code 'FOLDER_MISSING' 'a folder that does not exist'
}

Test-Case 'the assistant passes text to Claude Code, without tools and without the variables of other programs' {
    # A stand-in for the real program. It reports how it was started and what it received.
    $code = 'using System; using System.IO; using System.Text; class Program { static int Main(string[] a) {' +
        ' string folder = AppDomain.CurrentDomain.BaseDirectory; Stream output = Console.OpenStandardOutput();' +
        ' if (a[0] == "auth") { Write(output, File.ReadAllText(folder + "status.json")); return 0; }' +
        ' var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)).ReadToEnd();' +
        ' Write(output, String.Join("|", a) + "\n" + input.TrimStart((char)0xFEFF) + "\n" + Environment.GetEnvironmentVariable("ANTHROPIC_API_KEY") + "," + Environment.GetEnvironmentVariable("CLAUDE_CODE_OAUTH_TOKEN") + "\n" + Environment.CurrentDirectory); return 0; }' +
        ' static void Write(Stream output, string text) { byte[] bytes = Encoding.UTF8.GetBytes(text); output.Write(bytes, 0, bytes.Length); } }'
    $folder = Join-Path $work 'claude folder'
    [void][IO.Directory]::CreateDirectory($folder)
    [IO.File]::WriteAllText("$folder\claude.cs", $code)
    $compiler = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
    $built = Invoke-VcrTool $compiler @('/nologo', "/out:$folder\claude.exe", "$folder\claude.cs")
    if ($built.ExitCode -ne 0) { throw $built.Output }

    function Get-Code([scriptblock]$Body) { try { [void](& $Body); return 'none' } catch { return $_.Exception.GetBaseException().Code } }
    Assert-Equal (Get-Code { [Vcloudrunner.Assistant]::Find([string[]]@('', 'relative', 'C:\bad|name', "$work\nothing here")) }) 'NOT_INSTALLED' 'without the program'
    $program = [Vcloudrunner.Assistant]::Find([string[]]@("$work\nothing here", "`"$folder`""))
    Assert-Equal $program "$folder\claude.exe" 'the program'

    $instructions = Join-Path $root 'windows/agent/assistant-instructions.txt'
    foreach ($case in @(@('none', 'NOT_SIGNED_IN'), @('api_key', 'NOT_A_PLAN'), @('api_key_helper', 'NOT_A_PLAN'), @('third_party', 'NOT_A_PLAN'))) {
        [IO.File]::WriteAllText("$folder\status.json", "{ `"loggedIn`": true, `"authMethod`": `"$($case[0])`" }")
        Assert-Equal (Get-Code { [Vcloudrunner.Assistant]::Ask($program, $work, $instructions, 'x') }) $case[1] $case[0]
    }

    [IO.File]::WriteAllText("$folder\status.json", '{ "loggedIn": true, "authMethod": "claude.ai" }')
    $before = @($env:ANTHROPIC_API_KEY, $env:CLAUDE_CODE_OAUTH_TOKEN)
    try {
        $env:ANTHROPIC_API_KEY = 'paid'
        $env:CLAUDE_CODE_OAUTH_TOKEN = 'plan'
        # More than fits into a pipe at once.
        $question = "Warum? r" + [char]0xE4 + "k " + ('x' * 200000)
        $lines = [Vcloudrunner.Assistant]::Ask($program, $work, $instructions, $question) -split "`n"
    }
    finally { $env:ANTHROPIC_API_KEY = $before[0]; $env:CLAUDE_CODE_OAUTH_TOKEN = $before[1] }
    $arguments = $lines[0].Split('|')
    Assert-Equal $arguments[[Array]::IndexOf($arguments, '--tools') + 1] '' 'the tools'
    foreach ($needed in @('--strict-mcp-config', '--restricted', '--safe-mode', '--no-session-persistence')) { if ($arguments -notcontains $needed) { throw "$needed is missing" } }
    Assert-Equal $arguments[-1] $instructions 'the instructions'
    Assert-Equal $lines[1] $question 'the question'
    Assert-Equal $lines[2] ',plan' 'the variables'
    Assert-Equal $lines[3] (Join-Path $work 'assistant') 'the folder'
}

Test-Case 'phones get the address of the router network, not the one of a VPN' {
    function Test-Network([int]$Type, [string[]]$Routers) {
        $list = New-Object 'Collections.Generic.List[Net.IPAddress]'
        foreach ($router in $Routers) { $list.Add([Net.IPAddress]::Parse($router)) }
        return [Vcloudrunner.HostInformation]::LeadsToHomeNetwork([Enum]::ToObject([Net.NetworkInformation.NetworkInterfaceType], $Type), $list)
    }
    Assert-Equal (Test-Network 71 @('fe80::1', '192.168.1.1')) $true 'Wi-Fi'
    Assert-Equal (Test-Network 6 @()) $false 'an adapter of WSL'
    Assert-Equal (Test-Network 53 @('0.0.0.0')) $false 'WireGuard'
    Assert-Equal (Test-Network 23 @('10.0.0.1')) $false 'a dial-up VPN'
}

Test-Case 'the computer is described' {
    $details = [Vcloudrunner.HostInformation]::ToJson() | ConvertFrom-Json
    Assert-Equal $details.host.computerName $env:COMPUTERNAME 'the name'
    if ($details.host.memoryTotalBytes -lt 1GB -or $details.host.diskTotalBytes -lt 1GB) { throw 'memory or disk is missing' }
}

[IO.Directory]::Delete("\\?\$work", $true)
Remove-Item Env:\VCR_HOME
Write-Host "$(if ($script:failures) { "$($script:failures) failed" } else { 'all passed' })"
exit $(if ($script:failures) { 1 } else { 0 })
