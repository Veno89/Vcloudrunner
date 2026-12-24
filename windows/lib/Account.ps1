# A new password for somebody who can no longer sign in. Whoever uses this Windows account controls
# the installation anyway, so this asks for nothing that proves more than that.

# Runs in the control service, which already has the database and the library for passwords. The
# password arrives on the input, because arguments of programs can be read by other programs.
$script:VcrPasswordScript = @'
const { Client } = require('pg');
const bcrypt = require('bcrypt');
let text = '';
process.stdin.on('data', (part) => { text += part; }).on('end', async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  try {
    const { email, password } = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));
    const hash = await bcrypt.hash(password, 12);
    await client.connect();
    await client.query('begin');
    const user = await client.query('update users set password_hash = $1, updated_at = now() where email = $2 returning id', [hash, email]);
    if (user.rowCount !== 1) { process.exitCode = 3; return; }
    await client.query('update api_tokens set revoked_at = now(), updated_at = now() where user_id = $1 and label = $2 and revoked_at is null', [user.rows[0].id, 'Dashboard session']);
    await client.query('commit');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
  finally { await client.end().catch(() => {}); }
});
'@

function ConvertFrom-VcrSecret([Security.SecureString]$Secret) {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secret)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

function Get-VcrPasswordProblem([string]$Password, [string]$Repeated) {
    # The same limits as in the dashboard.
    if ($Password.Length -lt 8) { return 'The password needs at least 8 characters.' }
    if ($Password.Length -gt 128) { return 'The password may have 128 characters at most.' }
    if ($Password -cne $Repeated) { return 'The two passwords are different.' }
    return ''
}

function ConvertTo-VcrPasswordInput([string]$Email, [string]$Password) {
    # Base64, so that no code page can change special characters on the way.
    return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress @{ email = $Email; password = $Password })))
}

function Get-VcrAccounts {
    $result = Invoke-VcrCompose @('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'vcloudrunner', '-tAc', 'select email from users order by created_at') 30
    if ($result.ExitCode -ne 0) { Stop-WithProblem 'Vcloudrunner is not running.' 'Start Vcloudrunner first, then try again.' }
    return @($result.Output -split "`r?`n" | Where-Object { $_ })
}

function Set-VcrPassword {
    Write-VcrTitle 'New password for the dashboard'
    if ($script:VcrNonInteractive) { Stop-WithProblem 'A new password has to be typed by a person.' 'Choose this in "Vcloudrunner - More actions".' }
    $accounts = @(Get-VcrAccounts)
    if ($accounts.Count -eq 0) { Stop-WithProblem 'There is no account yet.' 'Open the dashboard and create one.' }

    $email = $accounts[0]
    if ($accounts.Count -gt 1) {
        $answer = (Read-Host '  Email address of the account').Trim()
        $email = $accounts | Where-Object { $_ -eq $answer } | Select-Object -First 1
        if (-not $email) { Stop-WithProblem 'There is no account with this email address.' 'Check the spelling and try again.' }
    }
    Write-Host "  Account: $email"
    Write-VcrStep 'Your applications, databases and settings are kept. The password is shown as stars.'

    while ($true) {
        $password = ConvertFrom-VcrSecret (Read-Host '  New password (at least 8 characters)' -AsSecureString)
        if ($password -eq '') { Write-VcrNote 'Nothing was changed.'; return }
        $repeated = ConvertFrom-VcrSecret (Read-Host '  The same password again' -AsSecureString)
        $problem = Get-VcrPasswordProblem $password $repeated
        if (-not $problem) { break }
        Write-VcrNote "$problem Try again, or press Enter to stop."
    }

    $script = ($script:VcrPasswordScript -replace '\s*\r?\n\s*', ' ').Trim()
    $result = Invoke-VcrTool 'docker' ((Get-VcrComposeArguments) + @('exec', '-T', 'api', 'node', '-e', $script)) 60 (ConvertTo-VcrPasswordInput $email $password)
    if ($result.ExitCode -ne 0) { Stop-WithProblem 'The password could not be changed. The old one is still valid.' 'Start Vcloudrunner and try again. If that does not help, choose Repair.' }
    Write-VcrOk 'The new password is valid. Sign in with it now.'
    Write-VcrStep 'Browsers that were signed in have to sign in again.'
}
