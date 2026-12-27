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

function Set-MarkedInput {
    # As on a computer whose console uses UTF-8. .NET then puts a mark in front of what other programs get.
    [Console]::InputEncoding = New-Object Text.UTF8Encoding($true)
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

foreach ($file in @('Core', 'Config', 'Checks', 'Platform', 'Update', 'Integration', 'Account')) { . (Join-Path $root "windows/lib/$file.ps1") }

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
    Set-MarkedInput
    $password = 'r' + [char]0xE4 + 'ksm' + [char]0xF6 + 'rg' + [char]0xE5 + 's "&" $1 \'
    $secret = New-Object Security.SecureString
    $password.ToCharArray() | ForEach-Object { $secret.AppendChar($_) }
    Assert-Equal (ConvertFrom-VcrSecret $secret) $password 'the typed password'

    $script = Join-Path $work 'input.ps1'
    # The bytes themselves: reading them as text would hide a mark in front of them.
    [IO.File]::WriteAllText($script, '$bytes = New-Object IO.MemoryStream; [Console]::OpenStandardInput().CopyTo($bytes); [Console]::Out.Write([Text.Encoding]::GetEncoding(28591).GetString($bytes.ToArray()))')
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

Test-Case 'the ports for other devices move as a block when one of them is taken' {
    $listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $port = $listener.LocalEndpoint.Port
    $starts = $script:VcrNetworkPortStarts
    try {
        Assert-Equal (Find-VcrTakenPort "$($port - 1)-$($port + 1)") $port 'the taken port'
        $script:VcrNetworkPortStarts = @(($port - 5), 28100)
        Assert-Equal (Find-VcrFreeNetworkPorts) '28100-28129' 'the free block'
    }
    finally { $listener.Stop(); $script:VcrNetworkPortStarts = $starts }
}

Test-Case 'every entry of the menu leads to an action, before and after the installation' {
    $source = [IO.File]::ReadAllText((Join-Path $root 'windows/Vcloudrunner.ps1'))
    $tree = [Management.Automation.Language.Parser]::ParseInput($source, [ref]$null, [ref]$null)
    . ([scriptblock]::Create($tree.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-VcrMenu' }, $true).Extent.Text))
    $actions = @($tree.ParamBlock.Parameters[0].Attributes | Where-Object { $_.TypeName.Name -eq 'ValidateSet' } | ForEach-Object { $_.PositionalArguments } | ForEach-Object { $_.Value })
    function Test-VcrTrustedHttps { return $false }
    function Test-VcrAutostart { return $true }
    function Read-VcrWayBack { return $script:way }
    $script:way = $null
    try {
        [IO.File]::Delete((Get-VcrConfigPath))
        Assert-Equal (@(Get-VcrMenu $false | ForEach-Object { $_[1] }) -join ' ') 'install check uninstall' 'before the installation'
        Write-VcrFile (Get-VcrConfigPath) "VCR_NETWORK_BIND=0.0.0.0`n"
        Assert-Equal (@(Get-VcrMenu $false | ForEach-Object { $_[1] }) -join ' ') 'start stop restart update repair network-off internet-on autostart-off' 'the menu'
        Assert-Equal (@(Get-VcrMenu $true | ForEach-Object { $_[1] }) -join ' ') 'open check diagnostics password https-on uninstall' 'the advanced menu'
        $script:way = @{}
        foreach ($entry in @(Get-VcrMenu $false) + @(Get-VcrMenu $true)) {
            Assert-Equal $entry.Count 2 'a text and an action'
            if ($entry[1] -notin $actions) { throw "there is no action $($entry[1])" }
        }
        Assert-Equal (@(Get-VcrMenu $true | ForEach-Object { $_[1] }) -contains 'back') $true 'the way back'
    }
    finally { [IO.File]::Delete((Get-VcrConfigPath)) }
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

# ---- New versions from GitHub ----

# A stand-in for GitHub: one version with these files, and the state of its tests.
function Set-NewVersion([string]$Id, [hashtable]$Files, [string]$Conclusion = 'success') {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $script:newId = $Id.PadRight(40, '0')
    $script:newChecks = $(if ($Conclusion -eq 'running') { '{"check_runs":[{"name":"checks","status":"in_progress","conclusion":null}]}' } else { '{"check_runs":[{"name":"security packages","status":"completed","conclusion":"failure"},{"name":"checks","status":"completed","conclusion":"success"},{"name":"windows","status":"completed","conclusion":"' + $Conclusion + '"}]}' })
    $script:newZip = Join-Path $work "version-$([Guid]::NewGuid().ToString('N')).zip"
    $zip = [IO.Compression.ZipFile]::Open($script:newZip, 'Create')
    try {
        foreach ($name in $Files.Keys) {
            $writer = New-Object IO.StreamWriter($zip.CreateEntry("Vcloudrunner-$($script:newId)/$name").Open())
            $writer.Write($Files[$name]); $writer.Dispose()
        }
    }
    finally { $zip.Dispose() }
}
function Invoke-VcrDownload([string]$Address, [string]$File = '') {
    if ($script:newId -eq '') { throw 'no network' }
    if ($File) { [IO.File]::Copy($script:newZip, $File, $true); return }
    if ($Address.EndsWith('/check-runs')) { return $script:newChecks }
    return '{"sha":"' + $script:newId + '","commit":{"message":"Better backups\n\nDetails","committer":{"date":"2026-01-02T03:04:05Z"}}}'
}
$program = @{ 'Vcloudrunner.cmd' = 'cmd 1'; 'windows/Vcloudrunner.ps1' = '# 1'; 'docker-compose.yml' = 'a: 1'; 'Dockerfile' = 'FROM a'; 'apps/old.ts' = 'old'; 'docs/guide.md' = 'guide 1' }
function New-ProgramFolder([hashtable]$Files) {
    $script:VcrRoot = Join-Path $work "program-$([Guid]::NewGuid().ToString('N'))"
    foreach ($name in $Files.Keys) { $path = Join-Path $script:VcrRoot $name; [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)); [IO.File]::WriteAllText($path, $Files[$name]) }
    foreach ($path in @((Get-VcrProgramRecordPath), (Get-VcrWayBackPath), (Get-VcrEarlierRecordPath), (Get-VcrSkippedPath), (Join-Path (Get-VcrHome) 'backups'))) { if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force } }
}
function Get-ProgramFiles {
    $start = (Get-Item -LiteralPath $script:VcrRoot).FullName.Length + 1
    return (Get-ChildItem -LiteralPath $script:VcrRoot -Recurse -File | Sort-Object FullName | ForEach-Object { "$($_.FullName.Substring($start).Replace('\', '/'))=$([IO.File]::ReadAllText($_.FullName))" }) -join ', '
}
function Get-Update { return @(Receive-VcrUpdate 6>$null)[-1] }
function Merge-Files([hashtable]$Changes, [string[]]$Without = @()) { $files = $program.Clone(); foreach ($name in $Changes.Keys) { $files[$name] = $Changes[$name] }; foreach ($name in $Without) { $files.Remove($name) }; return $files }
function Get-LauncherProblem([scriptblock]$Body) { try { & $Body 6>$null; return 'none' } catch { return $_.Exception.GetBaseException().Message } }
$realRoot = $script:VcrRoot

Test-Case 'a new version replaces the earlier one, and the earlier files and private ones are kept' {
    New-ProgramFolder (Merge-Files @{ 'docs/my notes.md' = 'private' })
    Set-NewVersion 'a1' (Merge-Files @{ 'docs/guide.md' = 'guide 2'; 'apps/new/part.ts' = 'new' })
    Assert-Equal (Get-Update) 'installed' 'the result'
    Assert-Equal (Get-ProgramFiles) 'apps/new/part.ts=new, apps/old.ts=old, docker-compose.yml=a: 1, Dockerfile=FROM a, docs/guide.md=guide 2, docs/my notes.md=private, Vcloudrunner.cmd=cmd 1, windows/Vcloudrunner.ps1=# 1' 'the program folder'
    $saved = @(Get-ChildItem -LiteralPath (Join-Path (Get-VcrHome) 'backups') -Filter 'program-*.zip')
    Expand-VcrDownload $saved[0].FullName (Join-Path $work 'saved')
    Assert-Equal ([IO.File]::ReadAllText((Join-Path $work 'saved/guide.md'))) 'guide 1' 'the earlier file'
    Assert-Equal (Get-Update) 'current' 'the second time'

    # Now it is known what belongs to the program, so files that are gone in the next version go here as well.
    Set-NewVersion 'a2' (Merge-Files @{ 'docs/guide.md' = 'guide 3' } @('apps/old.ts'))
    Assert-Equal (Get-Update) 'installed' 'the next version'
    Assert-Equal (Get-ProgramFiles) 'docker-compose.yml=a: 1, Dockerfile=FROM a, docs/guide.md=guide 3, docs/my notes.md=private, Vcloudrunner.cmd=cmd 1, windows/Vcloudrunner.ps1=# 1' 'the program folder of the next version'
    if (Test-Path -LiteralPath (Join-Path (Get-VcrHome) 'update')) { throw 'the download was not removed' }
}

Test-Case 'files that were changed on this computer are not overwritten' {
    New-ProgramFolder $program
    Set-NewVersion 'b1' $program
    Assert-Equal (Get-Update) 'current' 'the same version'
    [IO.File]::WriteAllText((Join-Path $script:VcrRoot 'docs/guide.md'), 'my change')
    Set-NewVersion 'b2' (Merge-Files @{ 'docs/guide.md' = 'guide 2'; 'Dockerfile' = 'FROM b' })
    $before = Get-ProgramFiles
    Assert-Equal (Get-Update) 'changed' 'the result'
    Assert-Equal (Get-ProgramFiles) $before 'the program folder'
    # The same change was published: nothing gets lost any more.
    Set-NewVersion 'b3' (Merge-Files @{ 'docs/guide.md' = 'my change'; 'Dockerfile' = 'FROM b' })
    Assert-Equal (Get-Update) 'installed' 'after the change was published'
}

Test-Case 'without network, and with a version that is not proven, everything stays' {
    New-ProgramFolder $program
    $before = Get-ProgramFiles
    foreach ($case in @(@('running', 'untested'), @('failure', 'untested'), @('cancelled', 'untested'))) {
        Set-NewVersion 'c1' (Merge-Files @{ 'Dockerfile' = 'FROM b' }) $case[0]
        Assert-Equal (Get-Update) $case[1] $case[0]
    }
    $script:newId = ''
    Assert-Equal (Get-Update) 'offline' 'without network'
    foreach ($files in @((Merge-Files @{ 'windows/Vcloudrunner.ps1' = 'if (' }), (Merge-Files @{ 'Dockerfile' = 'x' } @('docker-compose.yml')), (Merge-Files @{ '../../outside.txt' = 'x' }))) {
        Set-NewVersion 'c2' $files
        Assert-Equal (Get-Update) 'offline' 'a damaged download'
    }
    Assert-Equal (Get-ProgramFiles) $before 'the program folder'
    if (@(Get-ChildItem -LiteralPath $work -Recurse -Filter 'outside.txt').Count) { throw 'a file was written outside of the folder' }
}

Test-Case 'an update that is interrupted halfway is taken back' {
    New-ProgramFolder $program
    Set-NewVersion 'd1' $program
    [void](Get-Update)
    $before = Get-ProgramFiles
    $before1 = $script:newId
    Set-NewVersion 'd2' (Merge-Files @{ 'apps/a.ts' = 'new'; 'Dockerfile' = 'FROM b'; 'windows/Vcloudrunner.ps1' = '# 2' })
    $lock = [IO.File]::Open((Join-Path $script:VcrRoot 'windows/Vcloudrunner.ps1'), 'Open', 'Read', 'Read')
    try { $message = $(try { Get-Update } catch { $_.Exception.GetBaseException().Message }) } finally { $lock.Dispose() }
    if ($message -notmatch 'The earlier one is back') { throw "the message is: $message" }
    Assert-Equal (Get-ProgramFiles) $before 'the program folder'
    Assert-Equal (Read-VcrProgramRecord).Id $before1 'the recorded version'
    Assert-Equal (Get-Update) 'installed' 'the next try'
}

Test-Case 'the version before the last update can be brought back, and the one that was left is skipped' {
    # A stand-in for Docker that only knows the images of the platform.
    $script:images = @{}
    $script:started = @()
    function Set-Images([string]$Version) { foreach ($name in @('api', 'worker', 'dashboard')) { $script:images["vcloudrunner-platform/${name}:latest"] = "$name-$Version" } }
    function Invoke-VcrTool([string]$File, [string[]]$Arguments, [int]$TimeoutSeconds) {
        $answer = [pscustomobject]@{ ExitCode = 0; Output = '' }
        if ($Arguments[1] -eq 'inspect') { $answer.Output = [string]$script:images[$Arguments[-1]]; if (-not $answer.Output) { $answer.ExitCode = 1 } }
        elseif ($Arguments[1] -eq 'tag') { $script:images[$Arguments[3]] = $Arguments[2] }
        elseif ($Arguments[1] -eq 'rm') { if ($script:images.Values -contains $Arguments[2]) { throw 'an image that is used was removed' }; $script:removed += $Arguments[2] }
        else { throw "unexpected: $Arguments" }
        return $answer
    }
    function Start-VcrDockerDesktop { }
    function Stop-VcrAgent { }
    function Confirm-Vcr { return $true }
    function Start-VcrOtherVersion([string]$Action) { $script:started += $Action }
    $script:removed = @()

    New-ProgramFolder (Merge-Files @{ 'docs/my notes.md' = 'private' })
    Set-NewVersion 'e1' $program
    [void](Get-Update)
    $before = Get-ProgramFiles
    $first = $script:newId
    if ((Get-LauncherProblem { Undo-VcrUpdate }) -notmatch 'no earlier version') { throw 'a way back is offered without an update' }

    Set-Images '1'
    Set-NewVersion 'e2' (Merge-Files @{ 'docs/guide.md' = 'guide 2'; 'apps/new/part.ts' = 'new' } @('apps/old.ts'))
    Assert-Equal (Get-Update) 'installed' 'the update'
    Save-VcrImages
    Set-Images '2'
    # A second try after a build that failed must not take the new images for the earlier ones.
    Save-VcrImages
    Assert-Equal $script:images['vcloudrunner-platform/api:previous'] 'api-1' 'the image that is kept'

    [IO.File]::WriteAllText((Join-Path $script:VcrRoot 'docs/guide.md'), 'my change')
    if ((Get-LauncherProblem { Undo-VcrUpdate }) -notmatch 'changed on this computer: docs/guide\.md') { throw 'a changed file is not named' }
    [IO.File]::WriteAllText((Join-Path $script:VcrRoot 'docs/guide.md'), 'guide 2')

    Undo-VcrUpdate 6>$null
    Assert-Equal (Get-ProgramFiles) $before 'the program folder'
    Assert-Equal (Read-VcrProgramRecord).Id $first 'the recorded version'
    Assert-Equal $script:images['vcloudrunner-platform/worker:latest'] 'worker-1' 'the image that runs'
    Assert-Equal ($script:started -join ' ') 'start' 'the start without building'
    Assert-Equal (($script:removed | Sort-Object) -join ' ') 'api-2 dashboard-2 worker-2' 'the images that were removed'
    Assert-Equal (Get-Update) 'current' 'the version that was left'
    Assert-Equal (Get-ProgramFiles) $before 'the program folder after looking for updates'
    Set-NewVersion 'e3' (Merge-Files @{ 'docs/guide.md' = 'guide 3' })
    Assert-Equal (Get-Update) 'installed' 'the version after it'
}

Test-Case 'the start file survives being replaced while it runs' {
    $folder = Join-Path $work 'start file'
    [void][IO.Directory]::CreateDirectory("$folder\windows")
    [IO.File]::Copy((Join-Path $realRoot 'Vcloudrunner.cmd'), "$folder\Vcloudrunner.cmd")
    [IO.File]::WriteAllText("$folder\windows\Vcloudrunner.ps1", "[IO.File]::WriteAllText('$folder\Vcloudrunner.cmd', ('echo WRONG' + [char]13 + [char]10) * 200); Write-Output `"got `$args`"; exit 2")
    $result = Invoke-VcrTool 'cmd.exe' @('/c', "$folder\Vcloudrunner.cmd", 'update', '-NonInteractive')
    Assert-Equal $result.Output.Trim() 'got update -NonInteractive' 'the output'
    Assert-Equal $result.ExitCode 2 'the exit code'
}
$script:VcrRoot = $realRoot

# ---- Folder helper ----

$source = [IO.File]::ReadAllText((Join-Path $root 'windows/agent/FolderHelper.cs'))
Test-Case 'the folder helper compiles' {
    Add-Type -IgnoreWarnings -TypeDefinition ("#define WINDOWS_DESKTOP`n" + $source) -ReferencedAssemblies @('System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll')
}

function Get-Code([scriptblock]$Body) { try { [void](& $Body); return 'none' } catch { $problem = $_.Exception.GetBaseException(); if ($problem -is [Vcloudrunner.HelperException]) { return $problem.Code } else { throw } } }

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

Test-Case 'folders that Docker ignores are left out, only when the project is built that way' {
    $folder = Join-Path $work 'docker project'
    foreach ($path in @('src', 'docs\audits', 'docs\guide', 'packages\a\coverage', 'keep')) { [void][IO.Directory]::CreateDirectory("$folder\$path"); [IO.File]::WriteAllText("$folder\$path\file.txt", 'x') }
    [IO.File]::WriteAllText("$folder\Dockerfile", 'FROM scratch')
    [IO.File]::WriteAllText("$folder\notes.log", 'x')
    [IO.File]::WriteAllText("$folder\.dockerignore", "# comment`r`n/docs/audits/`r`n**/coverage`r`n*.log`r`nDockerfile`r`naudits`r`n")
    function Get-Names([bool]$DockerIgnore) { return ((New-Object Vcloudrunner.FolderScan $folder, 100, 1000000, $DockerIgnore).Files | ForEach-Object { $_.Name } | Sort-Object) -join ' ' }
    Assert-Equal (Get-Names $true) '.dockerignore Dockerfile docs/guide/file.txt keep/file.txt notes.log src/file.txt' 'the copied files'
    if ((Get-Names $false) -notmatch 'docs/audits/file.txt') { throw 'a project that Vcloudrunner builds itself lost files' }
    # With an exception, or rules of their own for one Dockerfile, everything is copied.
    [IO.File]::AppendAllText("$folder\.dockerignore", '!docs/audits/file.txt')
    if ((Get-Names $true) -notmatch 'docs/audits/file.txt') { throw 'an exception was ignored' }
    [IO.File]::WriteAllText("$folder\.dockerignore", 'docs')
    [IO.File]::WriteAllText("$folder\Dockerfile.dockerignore", '')
    if ((Get-Names $true) -notmatch 'docs/audits/file.txt') { throw 'the rules of the Dockerfile were ignored' }
}

Test-Case 'a full drive loses its oldest backup copies, and only when that is enough' {
    $folder = Join-Path $work 'copies'
    [void][IO.Directory]::CreateDirectory($folder)
    $names = 1..4 | ForEach-Object { "vcloudrunner-2026010$_-030000-0000000$_.vcrbackup" }
    foreach ($name in $names) { [IO.File]::WriteAllBytes("$folder\$name", (New-Object byte[] 1000)) }
    [IO.File]::WriteAllText("$folder\private.txt", 'x')
    $task = New-Object 'Collections.Generic.Dictionary[string,string]'
    $task['spare'] = "$($names[0])|vcloudrunner-20250101-030000-00000000.vcrbackup|..\copies\private.txt|$($names[1])|$($names[2])"
    $removed = New-Object 'Collections.Generic.List[string]'
    [Vcloudrunner.Backups]::MakeRoom($folder, 5000, $task, $removed)
    Assert-Equal $removed.Count 0 'copies deleted for nothing'
    [Vcloudrunner.Backups]::MakeRoom($folder, 1500, $task, $removed)
    Assert-Equal ($removed -join ' ') "$($names[0]) $($names[1])" 'the deleted copies'
    Assert-Equal ((Get-ChildItem -LiteralPath $folder | ForEach-Object { $_.Name }) -join ' ') "private.txt $($names[2]) $($names[3])" 'what is left'
}

Test-Case 'a notification cannot be broken by its text' {
    $toast = [xml][Vcloudrunner.Notifications]::Describe('Shop & "Blog"', '<b> stopped', 'http://localhost:8000/?a=1&b=2')
    Assert-Equal (($toast.toast.visual.binding.text) -join '|') 'Shop & "Blog"|<b> stopped' 'the text'
    Assert-Equal $toast.toast.launch 'http://localhost:8000/?a=1&b=2' 'the address'
}

Test-Case 'an update renews every ready-made program, and none of the platform itself' {
    $compose = [IO.File]::ReadAllText((Join-Path $root 'docker-compose.yml')) -replace "`r", ''
    $ready = @([regex]::Matches($compose, '(?m)^  ([a-z-]+):\n(?:(?!^  [a-z]).*\n)*?    image: (?!vcloudrunner-platform/)') | ForEach-Object { $_.Groups[1].Value } | Sort-Object)
    Write-VcrFile (Get-VcrConfigPath) "CLOUDFLARED_TOKEN=x`n"
    Assert-Equal ((Get-VcrBasePrograms | Sort-Object) -join ' ') ($ready -join ' ') 'the programs'
    Write-VcrFile (Get-VcrConfigPath) "A=1`n"
    if ((Get-VcrBasePrograms) -contains 'cloudflared') { throw 'the tunnel is downloaded although nobody uses it' }
}

Test-Case 'a failed automatic start is written down' {
    $wasWindows = $script:VcrIsWindows
    $script:VcrIsWindows = $false # No notification during the tests.
    try { Send-VcrStartProblem 'Docker is not ready yet.' '(file:1)' } finally { $script:VcrIsWindows = $wasWindows }
    if ([IO.File]::ReadAllText((Join-Path (Get-VcrHome) 'start.log')) -notmatch 'Docker is not ready yet\. \(file:1\)') { throw 'the reason is missing' }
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

Test-Case 'the assistant passes text to Claude Code, without the variables of other programs and with file tools only for code' {
    # A stand-in for the real program. It reports how it was started and what it received.
    $code = 'using System; using System.IO; using System.Text; class Program { static int Main(string[] a) {' +
        ' string folder = AppDomain.CurrentDomain.BaseDirectory; Stream output = Console.OpenStandardOutput();' +
        ' if (a[0] == "auth") { Write(output, File.ReadAllText(folder + "status.json")); return 0; }' +
        ' var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)).ReadToEnd();' +
        ' if (File.Exists("wait.txt")) System.Threading.Thread.Sleep(60000);' +
        ' Write(output, String.Join("|", a) + "\n" + input.TrimStart((char)0xFEFF) + "\n" + Environment.GetEnvironmentVariable("ANTHROPIC_API_KEY") + "," + Environment.GetEnvironmentVariable("CLAUDE_CODE_OAUTH_TOKEN") + "\n" + Environment.CurrentDirectory); return 0; }' +
        ' static void Write(Stream output, string text) { byte[] bytes = Encoding.UTF8.GetBytes(text); output.Write(bytes, 0, bytes.Length); } }'
    $folder = Join-Path $work 'claude folder'
    [void][IO.Directory]::CreateDirectory($folder)
    [IO.File]::WriteAllText("$folder\claude.cs", $code)
    $compiler = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'csc.exe'
    $built = Invoke-VcrTool $compiler @('/nologo', "/out:$folder\claude.exe", "$folder\claude.cs")
    if ($built.ExitCode -ne 0) { throw $built.Output }

    Assert-Equal (Get-Code { [Vcloudrunner.Assistant]::Find([string[]]@('', 'relative', 'C:\bad|name', "$work\nothing here")) }) 'NOT_INSTALLED' 'without the program'
    $program = [Vcloudrunner.Assistant]::Find([string[]]@("$work\nothing here", "`"$folder`""))
    Assert-Equal $program "$folder\claude.exe" 'the program'

    $agent = Join-Path $root 'windows/agent'
    foreach ($case in @(@('none', 'NOT_SIGNED_IN'), @('api_key', 'NOT_A_PLAN'), @('api_key_helper', 'NOT_A_PLAN'), @('third_party', 'NOT_A_PLAN'))) {
        [IO.File]::WriteAllText("$folder\status.json", "{ `"loggedIn`": true, `"authMethod`": `"$($case[0])`" }")
        Assert-Equal (Get-Code { [Vcloudrunner.Assistant]::Ask($program, $work, $agent, 'x', $null, $null) }) $case[1] $case[0]
    }

    [IO.File]::WriteAllText("$folder\status.json", '{ "loggedIn": true, "authMethod": "claude.ai" }')
    $before = @($env:ANTHROPIC_API_KEY, $env:CLAUDE_CODE_OAUTH_TOKEN)
    try {
        $env:ANTHROPIC_API_KEY = 'paid'
        $env:CLAUDE_CODE_OAUTH_TOKEN = 'plan'
        # More than fits into a pipe at once.
        $question = "Warum? r" + [char]0xE4 + "k " + ('x' * 200000)
        $lines = [Vcloudrunner.Assistant]::Ask($program, $work, $agent, $question, $null, $null) -split "`n"
    }
    finally { $env:ANTHROPIC_API_KEY = $before[0]; $env:CLAUDE_CODE_OAUTH_TOKEN = $before[1] }
    $arguments = $lines[0].Split('|')
    Assert-Equal $arguments[[Array]::IndexOf($arguments, '--tools') + 1] '' 'the tools'
    foreach ($needed in @('--strict-mcp-config', '--restricted', '--safe-mode', '--no-session-persistence')) { if ($arguments -notcontains $needed) { throw "$needed is missing" } }
    Assert-Equal $arguments[-1] (Join-Path $agent 'assistant-instructions.txt') 'the instructions'
    # Quotes and line breaks have to survive the command line.
    $schema = $arguments[[Array]::IndexOf($arguments, '--json-schema') + 1] | ConvertFrom-Json
    if ($schema.properties.actions.items.properties.type.enum -notcontains 'deploy') { throw 'the form of the answer is damaged' }
    Assert-Equal $lines[1] $question 'the question'
    Assert-Equal $lines[2] ',plan' 'the variables'
    Assert-Equal $lines[3] (Join-Path $work 'assistant\empty') 'the folder'

    $project = Join-Path $work 'asked project'
    [void][IO.Directory]::CreateDirectory($project)
    [IO.File]::WriteAllText("$project\app.js", 'x')
    $copy = New-Object Vcloudrunner.WorkingCopy $work, ([guid]::NewGuid().ToString()), ([Vcloudrunner.ChosenFolders]::Remember($work, $project))
    $lines = [Vcloudrunner.Assistant]::Ask($program, $work, $agent, 'x', $copy, $null) -split "`n"
    $arguments = $lines[0].Split('|')
    Assert-Equal $arguments[[Array]::IndexOf($arguments, '--tools') + 1] 'Read,Glob,Grep,Edit,Write' 'the tools for code'
    if ($arguments -notcontains '--restricted') { throw 'the tools are not kept inside the folder' }
    Assert-Equal $lines[3] $copy.Folder 'the folder with the copy'

    [IO.File]::WriteAllText("$($copy.Folder)\wait.txt", 'x')
    $watch = [Diagnostics.Stopwatch]::StartNew()
    Assert-Equal (Get-Code { [Vcloudrunner.Assistant]::Ask($program, $work, $agent, 'x', $copy, [Func[bool]] { $false }) }) 'STOPPED' 'a question nobody waits for'
    if ($watch.Elapsed.TotalSeconds -gt 30) { throw 'stopping took too long' }
    $copy.Remove()
    Assert-Equal (Test-Path -LiteralPath $copy.Folder) $false 'the copy is deleted'
}

Test-Case 'Claude gets a copy of the code, without anything private' {
    $project = Join-Path $work 'code project'
    $files = @{
        'src\app.js' = 'const port = 3000;'; 'package.json' = '{}'; '.env.example' = 'KEY='; 'docs\notes.md' = 'postgres://user:password@localhost/db'
        '.env' = 'KEY=1'; '.env.local' = 'KEY=1'; 'apps\web\.ENV.production' = 'KEY=1'; '.npmrc' = 'x'; 'server.key' = 'x'; 'secrets.json' = '{}'
        'src\stripe.js' = 'const key = "sk_live_1234567890abcdefgh";'; 'src\db.js' = '"postgres://app:Xy12abQ9zz@db.example.com/x"'
        '.gitignore' = "*.log`nprivate/`n/local.json`n!keep.log`nnotes-[ab].txt"; 'debug.log' = 'x'; 'src\deep.log' = 'x'; 'keep.log' = 'x'; 'src\local.json' = 'x'; 'local.json' = 'x'; 'notes-a.txt' = 'x'
        'web\.gitignore' = 'cache.txt'; 'web\cache.txt' = 'x'; 'web\page.txt' = 'x'; 'src\private\a.txt' = 'x'; '.git\config' = 'x'; 'node_modules\x\index.js' = 'x'; 'large.txt' = ('x' * 600KB)
    }
    foreach ($name in $files.Keys) { [void][IO.Directory]::CreateDirectory((Split-Path "$project\$name")); [IO.File]::WriteAllText("$project\$name", $files[$name]) }
    [IO.File]::WriteAllBytes("$project\logo.png", [byte[]]@(137, 80, 0, 1))
    [IO.File]::WriteAllBytes("$project\old.txt", [byte[]]@(71, 114, 246, 223, 101))

    $copy = New-Object Vcloudrunner.WorkingCopy $work, ([guid]::NewGuid().ToString()), ([Vcloudrunner.ChosenFolders]::Remember($work, $project))
    $copied = Get-ChildItem -LiteralPath $copy.Folder -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($copy.Folder.Length + 1) } | Sort-Object
    Assert-Equal ($copied -join ' ') ((@('.env.example', '.gitignore', 'docs\notes.md', 'keep.log', 'package.json', 'src\app.js', 'src\local.json', 'web\.gitignore', 'web\page.txt') | Sort-Object) -join ' ') 'the copied files'
    $note = $copy.Describe()
    foreach ($expected in @('(9 files)', '.env (may be private)', 'logo.png (not text)', 'old.txt (not text)', 'large.txt (large)', 'src/stripe.js (contains a password or key)')) { if (-not $note.Contains($expected)) { throw "'$expected' is missing in: $note" } }
    Assert-Equal $copy.StoreChanges() '' 'without changes'
    $copy.Remove()
    Assert-Equal ([IO.File]::ReadAllText("$project\.env")) 'KEY=1' 'the project folder'
}

Test-Case 'changes reach the project folder all together or not at all, and can be undone' {
    $project = Join-Path $work 'changed project'
    $outside = Join-Path $work 'linked folder'
    foreach ($path in @("$project\src", $outside)) { [void][IO.Directory]::CreateDirectory($path) }
    [void](New-Item -ItemType Junction -Path "$project\link" -Value $outside)
    $folderId = [Vcloudrunner.ChosenFolders]::Remember($work, $project)
    $umlaut = "gr" + [char]0xF6 + "n`r`n"

    function Reset-Project {
        [IO.File]::WriteAllText("$project\src\a.js", $umlaut)
        [IO.File]::WriteAllText("$project\src\b.js", 'old b')
        [IO.File]::WriteAllText("$project\.env", 'KEY=1')
        if (Test-Path -LiteralPath "$project\new") { [IO.Directory]::Delete("$project\new", $true) }
    }
    # Works like Claude: the files in the copy are changed, not those in the folder.
    function New-Change([hashtable]$Files) {
        $id = [guid]::NewGuid().ToString()
        $copy = New-Object Vcloudrunner.WorkingCopy $work, $id, $folderId
        foreach ($name in $Files.Keys) { [void][IO.Directory]::CreateDirectory((Split-Path "$($copy.Folder)\$name")); [IO.File]::WriteAllText("$($copy.Folder)\$name", $Files[$name]) }
        $json = $copy.StoreChanges()
        $copy.Remove()
        return @{ Id = $id; Json = ('{"x":1' + $json + '}' | ConvertFrom-Json) }
    }
    function Get-State { return (@('src\a.js', 'src\b.js', 'new\deep\c.js') | ForEach-Object { if (Test-Path -LiteralPath "$project\$_") { [IO.File]::ReadAllText("$project\$_") } else { '-' } }) -join '|' }

    Reset-Project
    $original = Get-State
    $change = New-Change @{ 'src\a.js' = "new a"; 'new\deep\c.js' = 'new c'; '.env' = 'KEY=stolen'; '.git\hooks\pre-commit' = 'x' }
    Assert-Equal (($change.Json.files | ForEach-Object { $_.path } | Sort-Object) -join ' ') 'new/deep/c.js src/a.js' 'the changed files'
    Assert-Equal (($change.Json.refusedFiles | Sort-Object) -join ' ') '.env .git/hooks/pre-commit' 'the refused files'
    $described = $change.Json.files | Where-Object { $_.path -eq 'src/a.js' }
    Assert-Equal $described.before $umlaut 'the text before'
    Assert-Equal (Get-State) $original 'nothing happens before it is confirmed'

    [Vcloudrunner.StoredChanges]::Apply($work, $change.Id)
    Assert-Equal (Get-State) 'new a|old b|new c' 'after confirming'
    Assert-Equal ([IO.File]::ReadAllText("$project\.env")) 'KEY=1' 'the private file'
    Assert-Equal (Get-Code { [Vcloudrunner.StoredChanges]::Apply($work, $change.Id) }) 'CHANGED_MEANWHILE' 'confirming twice'
    [Vcloudrunner.StoredChanges]::Undo($work, $change.Id)
    Assert-Equal (Get-State) $original 'after undoing'
    Assert-Equal (Test-Path -LiteralPath "$project\new") $false 'folders that were only made for it'

    # The person worked on one of the files in between. Neither file may change.
    $change = New-Change @{ 'src\a.js' = 'new a'; 'src\b.js' = 'new b' }
    [IO.File]::WriteAllText("$project\src\b.js", 'mine')
    Assert-Equal (Get-Code { [Vcloudrunner.StoredChanges]::Apply($work, $change.Id) }) 'CHANGED_MEANWHILE' 'a file that was changed meanwhile'
    Assert-Equal (Get-State) "$umlaut|mine|-" 'the work of the person'

    # The second file cannot be written, so the first one has to be set back.
    Reset-Project
    $change = New-Change @{ 'src\a.js' = 'new a'; 'src\b.js' = 'new b' }
    foreach ($locked in @('a', 'b')) {
        (Get-Item -LiteralPath "$project\src\$locked.js").IsReadOnly = $true
        Assert-Equal (Get-Code { [Vcloudrunner.StoredChanges]::Apply($work, $change.Id) }) 'FILE_NOT_WRITABLE' 'a protected file'
        (Get-Item -LiteralPath "$project\src\$locked.js").IsReadOnly = $false
        Assert-Equal (Get-State) $original "nothing is changed halfway ($locked)"
    }

    # A link leads out of the project folder.
    $change = New-Change @{ 'link\evil.txt' = 'x'; 'src\a.js' = 'new a' }
    Assert-Equal (Get-Code { [Vcloudrunner.StoredChanges]::Apply($work, $change.Id) }) 'BAD_TASK' 'a link'
    Assert-Equal @(Get-ChildItem -LiteralPath $outside).Count 0 'the folder behind the link'
    Assert-Equal (Get-State) $original 'nothing is changed'
    foreach ($id in @('..\..\x', ([guid]::NewGuid().ToString()))) { Assert-Equal (Get-Code { [Vcloudrunner.StoredChanges]::Apply($work, $id) }) 'BAD_TASK' $id }
    [IO.Directory]::Delete("$project\link")

    1..22 | ForEach-Object { $change = New-Change @{ 'src\a.js' = "version $_" } }
    if (@(Get-ChildItem -LiteralPath "$work\assistant\changes").Count -ne 20) { throw 'old changes are not removed' }
    [Vcloudrunner.StoredChanges]::Apply($work, $change.Id)
    Assert-Equal ([IO.File]::ReadAllText("$project\src\a.js")) 'version 22' 'the newest change is kept'
}

# ---- New commits, with real repositories in the temporary folder ----

$git = (Get-Command git.exe -ErrorAction SilentlyContinue | Select-Object -First 1)
if ($git) {
    $gitBefore = $env:GIT_CONFIG_GLOBAL
    $env:GIT_CONFIG_GLOBAL = Join-Path $work 'gitconfig'
    [IO.File]::WriteAllText($env:GIT_CONFIG_GLOBAL, "[user]`nname = Test`nemail = test@example.com`n[init]`ndefaultBranch = main`n")
    $gitFolders = [string[]]@(Split-Path $git.Source)
    $online = Join-Path $work 'online.git'
    $author = Join-Path $work 'author'
    $mine = Join-Path $work 'my project & co'

    function Invoke-Git([string]$Folder, [string[]]$Arguments) {
        $result = Invoke-VcrTool $git.Source (@('-C', $Folder) + $Arguments)
        if ($result.ExitCode -ne 0) { throw "git $Arguments`: $($result.Output)" }
        return $result.Output.Trim()
    }
    # What Git answered is only in the log of the helper, and a test that fails elsewhere needs it.
    $helperHome = [Vcloudrunner.FolderHelper].GetField('home', [Reflection.BindingFlags]'NonPublic, Static')
    $helperHome.SetValue($null, $work)
    function Get-HelperLog { if (Test-Path -LiteralPath "$work\agent.log") { return ((Get-Content -LiteralPath "$work\agent.log" | Select-Object -Last 4) -join ' / ') } }
    # A new pair of folders that follow the same online repository.
    function New-Repositories {
        foreach ($path in @($online, $author, $mine)) { if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force } }
        [void](Invoke-Git $work @('init', '--bare', '--quiet', $online))
        [void](Invoke-Git $work @('clone', '--quiet', $online, $author))
        Publish-Files @{ 'a.txt' = 'one'; 'b.txt' = 'one'; 'c.txt' = 'one'; 'web/page.txt' = 'one'; '.gitignore' = 'private.txt' }
        [void](Invoke-Git $work @('clone', '--quiet', $online, $mine))
        $script:asked = 0
    }
    function Publish-Files([hashtable]$Files) {
        foreach ($name in $Files.Keys) { [void][IO.Directory]::CreateDirectory((Split-Path "$author\$name")); [IO.File]::WriteAllText("$author\$name", $Files[$name]) }
        [void](Invoke-Git $author @('add', '--all', '--force'))
        [void](Invoke-Git $author @('commit', '--quiet', '-m', 'change'))
        [void](Invoke-Git $author @('push', '--quiet', 'origin', 'main'))
    }
    function Update-Mine([string]$Folder = $mine) {
        $changes = [Vcloudrunner.Repository]::Update($Folder, $gitFolders, [Action] { $script:asked++ }, [Func[bool]] { $true })
        if ($changes) { return "$($changes.Commits) with $($changes.Files)" }
    }
    function Get-Problem([scriptblock]$Body) { try { [void](& $Body); return 'none' } catch { $problem = $_.Exception.GetBaseException(); if ($problem -isnot [Vcloudrunner.HelperException]) { throw }; Assert-Equal $problem.Code 'FETCH_FAILED' $problem.Message; return $problem.Message } }
    function Get-Mine { return (@('a.txt', 'b.txt', 'c.txt', 'new/d.txt') | ForEach-Object { if (Test-Path -LiteralPath "$mine\$_") { [IO.File]::ReadAllText("$mine\$_").Trim() } else { '-' } }) -join ' ' }

    Test-Case 'an update gets new commits, and keeps work that is not in their way' {
        New-Repositories
        [IO.File]::WriteAllText("$mine\.git\hooks\post-merge", "#!/bin/sh`necho x > hook-was-here`n")
        Assert-Equal (Update-Mine) '0 with 0' 'without anything new'
        Publish-Files @{ 'a.txt' = 'two' }
        Publish-Files @{ 'new/d.txt' = 'two' }
        [IO.File]::WriteAllText("$mine\b.txt", 'mine')
        Assert-Equal (Update-Mine) '2 with 2' 'new commits'
        Assert-Equal (Get-Mine) 'two mine one two' 'the files'
        Assert-Equal $script:asked 2 'the platform was told'
        if (Test-Path -LiteralPath "$mine\hook-was-here") { throw 'a hook of the folder was started' }
        # The project may also be a folder inside the repository.
        Publish-Files @{ 'web/page.txt' = 'two' }
        Assert-Equal (Update-Mine "$mine\web") '1 with 1' 'from a folder inside'
        Assert-Equal ([IO.File]::ReadAllText("$mine\web\page.txt")) 'two' 'the file in it'
    }

    Test-Case 'folders that follow nothing online are left alone, without needing Git' {
        New-Repositories
        $none = [string[]]@()
        foreach ($name in @('plain folder', 'local only')) { [void][IO.Directory]::CreateDirectory("$work\$name") }
        [void](Invoke-Git $work @('init', '--quiet', "$work\local only"))
        foreach ($name in @('plain folder', 'local only')) { Assert-Equal ($null -eq [Vcloudrunner.Repository]::Update("$work\$name", $none, $null, $null)) $true $name }
        if ((Get-Problem { [Vcloudrunner.Repository]::Update($mine, $none, $null, $null) }) -notmatch 'not installed') { throw 'a missing Git is not explained' }
        # Another project that only lies in the folder of a repository.
        [void][IO.Directory]::CreateDirectory("$mine\unrelated")
        [IO.File]::WriteAllText("$mine\unrelated\x.txt", 'x')
        Assert-Equal ($null -eq (Update-Mine "$mine\unrelated")) $true 'an unrelated folder'
        [void](Invoke-Git $mine @('checkout', '--quiet', '-b', 'own'))
        Assert-Equal ($null -eq (Update-Mine)) $true 'a branch that is only here'
        Assert-Equal $script:asked 0 'nothing was fetched'
    }

    Test-Case 'an update never overwrites work in the folder' {
        New-Repositories
        Publish-Files @{ 'a.txt' = 'two'; 'b.txt' = 'two'; 'new/d.txt' = 'two'; 'private.txt' = 'theirs' }
        [IO.File]::WriteAllText("$mine\b.txt", 'mine')
        if ((Get-Problem { Update-Mine }) -notmatch 'would overwrite changes in this folder: b\.txt\. Nothing') { throw 'the changed file is not named' }
        Assert-Equal (Get-Mine) 'one mine one -' 'a changed file'
        [IO.File]::WriteAllText("$mine\b.txt", 'one')
        foreach ($name in @('new\d.txt', 'private.txt')) {
            [void][IO.Directory]::CreateDirectory("$mine\new")
            [IO.File]::WriteAllText("$mine\$name", 'mine')
            if ((Get-Problem { Update-Mine }) -notmatch [regex]::Escape($name.Replace('\', '/'))) { throw "$name is not named" }
            Assert-Equal ([IO.File]::ReadAllText("$mine\$name")) 'mine' $name
            Assert-Equal ([IO.File]::ReadAllText("$mine\a.txt")) 'one' 'the other files'
            Remove-Item -LiteralPath "$mine\$name"
        }
        [IO.File]::WriteAllText("$mine\c.txt", 'mine')
        [void](Invoke-Git $mine @('commit', '--quiet', '--all', '-m', 'own'))
        if ((Get-Problem { Update-Mine }) -notmatch 'each without the changes of the other') { throw 'changes on both sides are not explained' }
        Assert-Equal (Get-Mine) 'one one mine -' 'with changes on both sides'
    }

    Test-Case 'a file in use does not leave a mixture of two versions behind' {
        Set-MarkedInput
        New-Repositories
        Publish-Files @{ 'a.txt' = 'two'; 'b.txt' = 'two'; 'c.txt' = 'two'; 'new/d.txt' = 'two' }
        [IO.File]::WriteAllText("$mine\web\page.txt", 'mine')
        $open = [IO.File]::Open("$mine\b.txt", 'Open', 'Read', 'Read')
        try { $message = Get-Problem { Update-Mine } } finally { $open.Close() }
        if ($message -notmatch 'because of b\.txt.*Nothing was changed') { throw "$message Log: $(Get-HelperLog)" }
        Assert-Equal (Get-Mine) 'one one one -' 'the files'
        Assert-Equal (Invoke-Git $mine @('status', '--porcelain')) 'M web/page.txt' 'what Git sees'
        if (Test-Path -LiteralPath "$mine\new") { throw 'an empty folder was left behind' }
        Assert-Equal (Update-Mine) '1 with 4' 'when it is free again'
        Assert-Equal (Get-Mine) 'two two two two' 'the files afterwards'
        Assert-Equal ([IO.File]::ReadAllText("$mine\web\page.txt")) 'mine' 'other work'

        # Git replaces a file that only got a new date as well, which is not possible while it is in use.
        New-Repositories
        [IO.File]::WriteAllText("$mine\a.txt", 'two')
        [void][IO.Directory]::CreateDirectory("$mine\new")
        [IO.File]::WriteAllText("$mine\new\d.txt", 'two')
        [IO.File]::SetLastWriteTimeUtc("$mine\b.txt", [DateTime]::UtcNow.AddHours(-1))
        $open = [IO.File]::Open("$mine\b.txt", 'Open', 'Read', 'Read')
        try { Assert-Equal ([Vcloudrunner.Repository]::SetBack($git.Source, $mine, [string[]]@('a.txt', 'b.txt', 'c.txt'), [string[]]@("$mine\new\d.txt"))) $true 'setting back' } finally { $open.Close() }
        Assert-Equal (Get-Mine) 'one one one -' 'the files that were set back'
        [IO.File]::WriteAllText("$mine\a.txt", 'two')
        $open = [IO.File]::Open("$mine\a.txt", 'Open', 'Read', 'Read')
        try { Assert-Equal ([Vcloudrunner.Repository]::SetBack($git.Source, $mine, [string[]]@('a.txt'), [string[]]@())) $false 'what cannot be set back is reported' } finally { $open.Close() }
    }

    Test-Case 'a folder cannot start programs with its Git settings' {
        New-Repositories
        # Checking signatures starts the program that the folder names. So they are not checked here.
        [IO.File]::WriteAllText("$work\check.sh", "#!/bin/sh`ntouch '$("$work\program-was-here".Replace('\', '/'))'`n")
        [void](Invoke-Git $mine @('config', 'gpg.program', "$work\check.sh".Replace('\', '/')))
        [void](Invoke-Git $mine @('config', 'merge.verifySignatures', 'true'))
        Publish-Files @{ 'a.txt' = 'signed' }
        Assert-Equal (Update-Mine) '1 with 1' 'a folder that wants signatures checked'
        if (Test-Path -LiteralPath "$work\program-was-here") { throw 'the program for signatures was started' }
        [void](Invoke-Git $mine @('config', 'filter.lfs.smudge', 'git-lfs smudge -- %f'))
        Assert-Equal (Update-Mine) '0 with 0' 'the usual setting for large files'
        foreach ($setting in @('core.sshCommand', 'credential.helper', 'credential.https://example.com.helper', 'filter.lfs.smudge', 'filter.x.process', 'core.worktree')) {
            [void](Invoke-Git $mine @('config', $setting, "$work\author"))
            if ((Get-Problem { Update-Mine }) -notmatch 'can start other programs') { throw "$setting was used" }
            [void](Invoke-Git $work @('config', '--file', "$mine\.git\config", '--unset', $setting))
        }
    }
    $env:GIT_CONFIG_GLOBAL = $gitBefore
    $helperHome.SetValue($null, $null)
    # Git protects its files against changes, also against the removal at the end.
    foreach ($path in @($online, $author, $mine, "$work\local only")) { Remove-Item -LiteralPath $path -Recurse -Force }
}
else { Write-Host 'skip  new commits, because Git is not installed' }

Test-Case 'problems with the online repository are explained, without passwords' {
    foreach ($case in @(@('https://github.com/a/b.git', 'GitHub'), @('git@github.com:a/b.git', 'GitHub'), @('https://me:pw@gitlab.com/a/b', 'GitLab'), @('ssh://git@code.example.com:2222/a', 'code.example.com'), @('C:/folder/b.git', 'the repository'))) {
        Assert-Equal ([Vcloudrunner.Repository]::DescribeServer($case[0])) $case[1] $case[0]
    }
    foreach ($case in @(
        @("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", 'cannot be reached'),
        @("fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'did not give access'),
        @("remote: Repository not found.`nfatal: repository 'https://github.com/a/b.git/' not found", 'did not give access'),
        @("warning: x`nfatal: strange 'https://me:pw@example.com/b.git'`n", "Git reports: strange 'https://example.com/b.git'")
    )) {
        $message = [Vcloudrunner.Repository]::DescribeFetchProblem($case[0], 'GitHub')
        if (-not $message.Contains($case[1]) -or $message.Contains('pw')) { throw $message }
    }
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

Test-Case 'a platform that is gone is reported once, and not because the computer slept' {
    $outage = New-Object Vcloudrunner.Outage
    $said = @(1..60 | Where-Object { $outage.IsWorthSaying(15000) })
    Assert-Equal ($said -join ',') '20' 'after five minutes, once'
    $outage.End()
    Assert-Equal (@(1..19 | Where-Object { $outage.IsWorthSaying(15000) }).Count) 0 'after it was back'
}

Test-Case 'the computer is described' {
    $details = [Vcloudrunner.HostInformation]::ToJson() | ConvertFrom-Json
    Assert-Equal $details.host.computerName $env:COMPUTERNAME 'the name'
    Assert-Equal $details.host.programVersion $null 'the version of an installation that has none'
    if ($details.host.memoryTotalBytes -lt 1GB -or $details.host.diskTotalBytes -lt 1GB) { throw 'memory or disk is missing' }
}

Test-Case 'the day of the last security fixes is kept, and only changes when they really arrived' {
    $path = Get-VcrProgramsCheckedPath
    function Invoke-VcrCompose([string[]]$Arguments, [int]$TimeoutSeconds) { return [pscustomobject]@{ ExitCode = $script:exit; Output = ''; ErrorOutput = '' } }
    $script:exit = 0
    if (Test-Path -LiteralPath $path) { [IO.File]::Delete($path) }
    Build-VcrPlatform $false 6>$null
    Assert-Equal ([IO.File]::ReadAllText($path)) ([DateTime]::UtcNow.ToString('yyyy-MM-dd')) 'the day of the installation'
    Write-VcrFile $path '2026-01-31'
    Build-VcrPlatform $false 6>$null
    Assert-Equal ([IO.File]::ReadAllText($path)) '2026-01-31' 'the day after an ordinary build'
    $script:exit = 1
    Update-VcrBasePrograms 6>$null
    Assert-Equal ([IO.File]::ReadAllText($path)) '2026-01-31' 'the day without internet'
    $script:exit = 0
    Update-VcrBasePrograms 6>$null
    Assert-Equal ([IO.File]::ReadAllText($path)) ([DateTime]::UtcNow.ToString('yyyy-MM-dd')) 'the day of the update'
    Assert-Equal $env:VCR_FIXES_OF '2026-01-31' 'the day that the images were told'
    # The first update from an earlier version, and there is no internet.
    [IO.File]::Delete($path)
    function Update-VcrBasePrograms { }
    Build-VcrPlatform $true 6>$null
    Assert-Equal $env:VCR_FIXES_OF '' 'the day when none is known'
}

Test-Case 'uninstalling removes everything without the settings file, and says so when something is left' {
    # A stand-in for Docker. Nothing here may reach the real one, or the shortcuts of this account.
    function Start-VcrDockerDesktop { }
    function Stop-VcrAgent { }
    function Confirm-Vcr { return $true }
    function Read-Host { return $script:typed }
    function Invoke-VcrTool([string]$File, [string[]]$Arguments, [int]$TimeoutSeconds) {
        if ($File -ne 'docker') { throw "unexpected program: $File" }
        $script:commands += ($Arguments | Select-Object -First 2) -join ' '
        $answer = [pscustomobject]@{ ExitCode = 0; Output = '' }
        $what = $(if ($Arguments[0] -eq 'ps') { 'container' } else { $Arguments[0] })
        if ($Arguments[0] -eq 'ps' -or $Arguments[1] -eq 'ls') {
            $owner = $(if ("$Arguments" -match 'compose\.project=vcloudrunner') { 'platform' } elseif ("$Arguments" -match 'vcloudrunner\.managed=true') { 'app' } else { 'image' })
            $answer.Output = (@($script:things | Where-Object { $_.StartsWith("$what $owner ") } | ForEach-Object { $_.Split(' ')[2] }) -join "`n") + "`n"
        }
        elseif ($Arguments[0] -eq 'rm' -or $Arguments[1] -eq 'rm') {
            $kind = $(if ($Arguments[0] -eq 'rm') { 'container' } else { $Arguments[0] })
            $script:things = @($script:things | Where-Object { -not ($_.StartsWith("$kind ") -and $_.Split(' ')[2] -in $Arguments -and $_.Split(' ')[2] -ne $script:stuck) })
        }
        elseif ($Arguments[0] -ne 'stop' -and "$Arguments" -notmatch '^run --rm --pull never .* nft delete table inet vcloudrunner$') { throw "unexpected: $Arguments" }
        return $answer
    }
    $all = @('container platform worker', 'container platform postgres', 'container app shop', 'network platform net', 'network app shop-net', 'volume platform postgres_data', 'volume app shop-files', 'image app shop-1', 'container other mine', 'volume other mine')
    $wasWindows = $script:VcrIsWindows
    $script:VcrIsWindows = $false
    $script:VcrNonInteractive = $false
    try {
        # The settings file is missing. Docker Compose cannot even start then.
        [IO.File]::Delete((Get-VcrConfigPath))
        $script:things = $all; $script:commands = @(); $script:stuck = ''; $script:typed = ''
        Uninstall-Vcr 6>$null
        Assert-Equal ($script:things -join ', ') 'volume platform postgres_data, volume app shop-files, image app shop-1, container other mine, volume other mine' 'what stays without DELETE'

        Write-VcrFile (Get-VcrConfigPath) "A=1`n"
        $script:things = $all; $script:stuck = 'postgres_data'; $script:typed = 'DELETE'
        if ((Get-LauncherProblem { Uninstall-Vcr }) -notmatch 'Not everything could be removed: postgres_data') { throw 'data that is left is not named' }
        Assert-Equal ([IO.File]::Exists((Get-VcrConfigPath))) $true 'the settings while data is left'

        $script:stuck = ''
        Uninstall-Vcr 6>$null
        Assert-Equal ($script:things -join ', ') 'container other mine, volume other mine' 'what stays after DELETE'
        Assert-Equal ([IO.File]::Exists((Get-VcrConfigPath))) $false 'the settings afterwards'
    }
    finally { $script:VcrIsWindows = $wasWindows }
}

[IO.Directory]::Delete("\\?\$work", $true)
Remove-Item Env:\VCR_HOME
Write-Host "$(if ($script:failures) { "$($script:failures) failed" } else { 'all passed' })"
exit $(if ($script:failures) { 1 } else { 0 })
