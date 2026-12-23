# Windows verification

The platform was developed and tested in a Linux environment. The launcher ran there with PowerShell 7,
and its scripts were checked against PowerShell 5.1 rules and compiled against .NET Framework 4.8. Things
that only exist on Windows could not be tested. This list confirms them. It takes about an hour, plus
downloads.

Use a computer or a Windows account without important Docker data. Note the Windows version, the Docker
Desktop version and the result of each step.

## Not verified yet

| Area | Why it needs Windows |
|---|---|
| Checks of Windows, WSL and Docker Desktop | They read Windows versions and `wsl.exe` |
| Starting Docker Desktop from the launcher | `docker desktop start` and the installed program |
| Folder window, its foreground behaviour, file window for backups | Windows dialogs |
| Shortcuts, automatic start after signing in | Start menu and Startup folder |
| File permissions of the settings file | `icacls` |
| Trusting the certificate authority | Windows certificate store |
| Memory, processor and network details of the computer | Windows interfaces |
| Notifications | Windows notification area |
| Published ports and `*.localhost` with Docker Desktop | Its own network layer |
| Access from another device, Windows Firewall | A second device |
| A connected Cloudflare tunnel with a real domain | An account and a domain |
| Behaviour after sleep and Windows updates | A real computer |

## Procedure

### 1. Installing

1. Without Docker Desktop: double-click `Vcloudrunner.cmd`. **Expected:** it names what is missing, offers
   the official page and changes nothing.
2. Install Docker Desktop, leave it closed, start again. **Expected:** Docker Desktop is started, the
   services are prepared, the dashboard opens, shortcuts exist.
3. Create the account. Open the page `/register` again. **Expected:** registration is closed.
4. Run the launcher three more times. **Expected:** same port, same account, no new keys. Compare:

```powershell
Get-FileHash "$env:LOCALAPPDATA\Vcloudrunner\vcloudrunner.env"
```

5. **Expected:** only your account, SYSTEM and administrators appear here:

```powershell
icacls "$env:LOCALAPPDATA\Vcloudrunner\vcloudrunner.env"
```

### 2. Folders

1. Create `D:\Kod\Min räksmörgås & co` (or on C:) with an `index.html`. Add project, Choose folder.
   **Expected:** the window comes to the front. Cancel leads back without an error.
2. Choose it, deploy, open `http://min-raksmorgas-co.localhost`. **Expected:** the page appears in Chrome,
   Edge and Firefox.
3. Rename the folder and choose Update. **Expected:** a clear message, and the application keeps running.
4. Repeat with a folder on a USB drive, a folder in OneDrive with files that are only online, and a path
   with more than 260 characters. Note what happens.
5. Choose `C:\` and your user folder. **Expected:** both are refused.

### 3. Everyday use

1. Start menu: Stop, then Start. **Expected:** applications come back. One that you stopped stays stopped.
2. Quit Docker Desktop while an application runs. Reload the dashboard. Start Vcloudrunner again.
   **Expected:** everything returns without another action.
3. Occupy port 80 before the first start, for example with IIS. **Expected:** Repair picks another port and
   addresses contain it.
4. Switch on the automatic start, restart Windows, sign in and wait. **Expected:** applications run without
   a click. Note how long it takes.
5. Let the computer sleep for ten minutes and wake it. **Expected:** applications answer within a minute.
6. Overview page: compare memory, processor and disk with the Task Manager.

### 4. Access

1. "More actions", Home network. Set a project to Home network and open the address on a phone.
   **Expected:** it opens after Windows asked about Docker Desktop, or after setting the network to private.
2. Open port 8000 and port 80 of the computer on the phone. **Expected:** neither answers.
3. Switch on HTTPS for a project and choose Trust secure addresses. **Expected:** Windows asks for
   confirmation. After restarting the browser there is no warning. Uninstall removes the certificate.
4. With an account at Cloudflare: follow the steps under Access and choose Check. **Expected:** "Works".
   Open the dashboard address through the tunnel. **Expected:** nothing.

### 5. Backups

1. Choose a folder on a USB drive, set a recovery password, back up. **Expected:** one file on the drive.
2. Unplug the drive and back up again. **Expected:** the overview reports it. After plugging it in, the
   copy follows by itself.
3. Restore a project as a copy, compare the data and delete the copy.
4. On a second Windows account or computer: install, open the file, enter the password, restore.

### 6. Problems on purpose

1. Deploy a project that stops right away (`throw new Error('test')`). **Expected:** an explanation. A
   running older version is not affected. A notification appears in the corner of the screen.
2. Run the end-to-end tests. They need Node.js 22 and an installation without the folder helper:

```powershell
powershell -ExecutionPolicy Bypass -File windows\Vcloudrunner.ps1 stop
```

```powershell
powershell -ExecutionPolicy Bypass -File windows\Vcloudrunner.ps1 start -NoHelper -NoBrowser
```

```powershell
$env:VCR_EMAIL = 'you@example.com'; $env:VCR_PASSWORD = 'your password'; npm install; npm run test:e2e
```

### 7. Removing

1. "More actions", `uninstall`, press Enter at the question. Install again. **Expected:** everything is back.
2. `uninstall` and type DELETE. **Expected:** nothing with these labels is left, and other Docker data is
   untouched:

```powershell
docker ps -a --filter label=vcloudrunner.managed=true
```

```powershell
docker volume ls --filter label=com.docker.compose.project=vcloudrunner
```
