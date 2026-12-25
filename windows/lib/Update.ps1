# New versions of Vcloudrunner from GitHub, for a program folder without a Git history.

$script:VcrRepository = 'Veno89/Vcloudrunner'

function Invoke-VcrDownload([string]$Address, [string]$File = '') {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $client = New-Object Net.WebClient
    $client.Headers['User-Agent'] = 'Vcloudrunner-update'
    $client.Encoding = [Text.Encoding]::UTF8
    try {
        if ($File) { $client.DownloadFile($Address, $File) } else { return $client.DownloadString($Address) }
    }
    finally { $client.Dispose() }
}

function Get-VcrNewestVersion {
    $commit = Invoke-VcrDownload "https://api.github.com/repos/$($script:VcrRepository)/commits/main" | ConvertFrom-Json
    if ($commit.sha -notmatch '^[0-9a-f]{40}$') { throw 'The answer of GitHub is not readable.' }
    # GitHub tests every version. Only one that passed is worth installing.
    $checks = @((Invoke-VcrDownload "https://api.github.com/repos/$($script:VcrRepository)/commits/$($commit.sha)/check-runs" | ConvertFrom-Json).check_runs)
    $state = 'passed'
    if ($checks.Count -eq 0 -or @($checks | Where-Object { $_.status -ne 'completed' }).Count -gt 0) { $state = 'running' }
    if (@($checks | Where-Object { $_.status -eq 'completed' -and $_.conclusion -notin @('success', 'skipped', 'neutral') }).Count -gt 0) { $state = 'failed' }
    return @{ Id = $commit.sha; State = $state; Title = ($commit.commit.message -split "`n")[0].Trim(); Date = ([string]$commit.commit.committer.date).Split('T')[0].Split(' ')[0] }
}

function Get-VcrFileHash([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { return '' }
    $algorithm = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream)) -replace '-', '').ToLowerInvariant() }
    finally { $stream.Dispose(); $algorithm.Dispose() }
}

# Which files belong to the installed version, and what was in them. This tells files that were changed
# on this computer from files that are only older.
function Get-VcrProgramRecordPath { return Join-Path (Get-VcrHome) 'program.txt' }

function Read-VcrProgramRecord {
    $path = Get-VcrProgramRecordPath
    if (-not [IO.File]::Exists($path)) { return $null }
    $lines = @([IO.File]::ReadAllLines($path))
    $files = @{}
    foreach ($line in ($lines | Select-Object -Skip 1)) { if ($line -match '^([0-9a-f]{64}) (.+)$') { $files[$Matches[2]] = $Matches[1] } }
    if ($lines.Count -eq 0 -or $files.Count -eq 0) { return $null }
    return @{ Id = $lines[0]; Files = $files }
}

function Save-VcrProgramRecord([string]$Id, [hashtable]$Files) {
    Write-VcrFile (Get-VcrProgramRecordPath) ((@($Id) + @($Files.Keys | Sort-Object | ForEach-Object { "$($Files[$_]) $_" }) -join "`n") + "`n")
}

function Expand-VcrDownload([string]$Archive, [string]$Folder) {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $root = [IO.Path]::GetFullPath($Folder).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        foreach ($entry in $zip.Entries) {
            # Everything is in one folder with the name of the version.
            $name = $entry.FullName.Substring($entry.FullName.IndexOf('/') + 1)
            if ($name -eq '' -or $name.EndsWith('/')) { continue }
            $target = [IO.Path]::GetFullPath((Join-Path $root $name))
            if (-not $target.StartsWith($root)) { throw 'The download contains a file outside of its folder.' }
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
        }
    }
    finally { $zip.Dispose() }
}

function Test-VcrDownload([string]$Folder) {
    foreach ($name in @('Vcloudrunner.cmd', 'windows/Vcloudrunner.ps1', 'docker-compose.yml', 'Dockerfile')) {
        if (-not [IO.File]::Exists((Join-Path $Folder $name))) { throw "The download is incomplete: $name is missing." }
    }
    foreach ($script in Get-ChildItem -LiteralPath (Join-Path $Folder 'windows') -Recurse -Filter '*.ps1') {
        $errors = $null
        [void][Management.Automation.Language.Parser]::ParseFile($script.FullName, [ref]$null, [ref]$errors)
        if ($errors) { throw "The download is damaged: $($script.Name) is not readable." }
    }
}

function Compare-VcrProgram([string]$Folder, $Record) {
    $plan = @{ Write = @(); Remove = @(); Changed = @(); Files = @{} }
    $start = (Get-Item -LiteralPath $Folder).FullName.TrimEnd('\', '/').Length + 1
    foreach ($file in Get-ChildItem -LiteralPath $Folder -Recurse -File -Force) { $plan.Files[$file.FullName.Substring($start).Replace('\', '/')] = Get-VcrFileHash $file.FullName }
    foreach ($name in ($plan.Files.Keys | Sort-Object)) {
        $here = Get-VcrFileHash (Join-Path $script:VcrRoot $name)
        if ($here -eq $plan.Files[$name]) { continue }
        if ($here -and $Record -and $here -ne [string]$Record.Files[$name]) { $plan.Changed += $name } else { $plan.Write += $name }
    }
    if ($Record) {
        foreach ($name in ($Record.Files.Keys | Sort-Object)) {
            if ($plan.Files.ContainsKey($name)) { continue }
            $here = Get-VcrFileHash (Join-Path $script:VcrRoot $name)
            if ($here -eq $Record.Files[$name]) { $plan.Remove += $name } elseif ($here) { $plan.Changed += $name }
        }
    }
    return $plan
}

function Save-VcrProgramFiles([string[]]$Names) {
    # Everything that is about to be replaced or removed, so that nothing can get lost.
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $folder = Join-Path (Get-VcrHome) 'backups'
    [void][IO.Directory]::CreateDirectory($folder)
    $file = Join-Path $folder "program-$(Get-Date -Format 'yyyyMMdd-HHmmss-fff').zip"
    $zip = [IO.Compression.ZipFile]::Open($file, 'Create')
    try {
        foreach ($name in $Names) {
            $path = Join-Path $script:VcrRoot $name
            if ([IO.File]::Exists($path)) { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $path, $name) }
        }
    }
    finally { $zip.Dispose() }
    Get-ChildItem -LiteralPath $folder -Filter 'program-*.zip' | Sort-Object Name -Descending | Select-Object -Skip 5 | Remove-Item -Force
    return $file
}

function Restore-VcrProgramFiles([string]$File, [string[]]$Names, [hashtable]$Before) {
    # Returns the names that could not be set back. The file that caused the trouble is usually still as
    # it was, and must not keep the others from coming back.
    $failed = @()
    $zip = [IO.Compression.ZipFile]::OpenRead($File)
    try {
        foreach ($name in $Names) {
            try {
                $path = Join-Path $script:VcrRoot $name
                if ((Get-VcrFileHash $path) -eq $Before[$name]) { continue }
                if ($Before[$name]) { [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($name), $path, $true) } else { [IO.File]::Delete($path) }
            }
            catch { $failed += $name }
        }
    }
    finally { $zip.Dispose() }
    return $failed
}

function Install-VcrProgram([string]$Folder, [hashtable]$Plan, [string]$Id) {
    $names = $Plan.Write + $Plan.Remove
    $before = @{}
    foreach ($name in $names) { $before[$name] = Get-VcrFileHash (Join-Path $script:VcrRoot $name) }
    $saved = Save-VcrProgramFiles $names
    try {
        foreach ($name in $Plan.Write) {
            $target = Join-Path $script:VcrRoot $name
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            [IO.File]::Copy((Join-Path $Folder $name), $target, $true)
        }
        foreach ($name in $Plan.Remove) { [IO.File]::Delete((Join-Path $script:VcrRoot $name)) }
        Save-VcrProgramRecord $Id $Plan.Files
    }
    catch {
        # Half of a new version would not work. The earlier files come back.
        $reason = $_.Exception.GetBaseException().Message
        $failed = @(Restore-VcrProgramFiles $saved $names $before)
        if ($failed.Count -gt 0) { Stop-WithProblem 'The new version could not be written completely, and the earlier one could not be set back.' "Close programs that use files in $($script:VcrRoot). Then copy these files from $saved into it: $($failed -join ', '). ($reason)" }
        Stop-WithProblem 'The new version could not be written to the program folder. The earlier one is back.' "Close programs that use files in $($script:VcrRoot) and try again. ($reason)"
    }
    return $saved
}

function Receive-VcrUpdate {
    # Returns 'installed', 'current', 'offline', 'untested' or 'changed'. Whatever happens, the program
    # folder holds one complete version afterwards.
    Write-VcrStep 'Looking for a new version on GitHub'
    try { $newest = Get-VcrNewestVersion }
    catch { Write-VcrNote "GitHub could not be reached, so there is no new version. ($($_.Exception.GetBaseException().Message))"; return 'offline' }

    $record = Read-VcrProgramRecord
    if ($record -and $record.Id -eq $newest.Id) { Write-VcrOk 'You already have the newest version'; return 'current' }
    if ($newest.State -eq 'running') { Write-VcrNote 'There is a new version, but it is still being tested. Choose Update again in a few minutes.'; return 'untested' }
    if ($newest.State -eq 'failed') { Write-VcrNote 'There is a new version, but it did not pass its tests. It is left out until the next one.'; return 'untested' }

    $work = Join-Path (Get-VcrHome) 'update'
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    [void][IO.Directory]::CreateDirectory($work)
    try {
        $new = Join-Path $work 'new'
        try {
            Invoke-VcrDownload "https://codeload.github.com/$($script:VcrRepository)/zip/$($newest.Id)" (Join-Path $work 'new.zip')
            Expand-VcrDownload (Join-Path $work 'new.zip') $new
            Test-VcrDownload $new
        }
        catch { Write-VcrNote "The new version could not be downloaded. ($($_.Exception.GetBaseException().Message))"; return 'offline' }

        $plan = Compare-VcrProgram $new $record
        if ($plan.Changed.Count -gt 0) {
            Write-VcrNote 'There is a new version, but these program files were changed on this computer:'
            $plan.Changed | Select-Object -First 5 | ForEach-Object { Write-VcrStep "  $_" }
            if ($plan.Changed.Count -gt 5) { Write-VcrStep "  and $($plan.Changed.Count - 5) more" }
            Write-VcrStep 'They are not overwritten, so the new version was left out.'
            return 'changed'
        }
        if ($plan.Write.Count + $plan.Remove.Count -eq 0) {
            Save-VcrProgramRecord $newest.Id $plan.Files
            Write-VcrOk 'You already have the newest version'
            return 'current'
        }
        $saved = Install-VcrProgram $new $plan $newest.Id
        Write-VcrOk "Downloaded the version of $($newest.Date): $($newest.Title)"
        Write-VcrStep "Earlier program files: $saved"
        return 'installed'
    }
    finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}

function Start-VcrNewVersion {
    # The new version installs itself. This window still runs the earlier one.
    $arguments = @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $script:VcrRoot 'windows/Vcloudrunner.ps1'), 'finish-update')
    if ($script:VcrNonInteractive) { $arguments += '-NonInteractive' }
    if ($script:VcrNoHelper) { $arguments += '-NoHelper' }
    $process = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList (($arguments | ForEach-Object { ConvertTo-VcrArgument $_ }) -join ' ') -NoNewWindow -PassThru
    # Not -Wait: that would also wait for the folder helper, which never ends.
    [void]$process.Handle
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { Stop-WithProblem 'The new version could not be started.' 'The reason is above. Choose Update to try again, or Repair.' }
}
