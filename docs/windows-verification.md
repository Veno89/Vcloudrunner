# Windows verification

The platform was developed in a Linux environment. This page says what was confirmed on a real Windows
computer, what was not, and how to repeat it.

## Results of 23 and 24 December 2026

| | |
|---|---|
| Windows | Windows 11 Home 26H2, build 26300.10251, Windows PowerShell 5.1.26100.10248 |
| Docker Desktop | 4.103.0 (engine 29.10.2, Compose 5.8.1), WSL 2.6.3 |
| Computer | 24 processors, 32 GB of memory, network cable, a VPN switched on |

"Works" means that it was seen working on this computer. The numbers belong to the steps below.

| Step | Result |
|---|---|
| 1.1 Without Docker Desktop | **Not tested.** Docker Desktop was already installed, and removing it would have put other data at risk |
| 1.2 First start, Docker Desktop closed | Works. 132 seconds including the start of Docker Desktop, downloads and builds. A few images were already on the computer. One problem fixed: Windows asked whether PowerShell may be reached from the network |
| 1.3 Account | Works. `/register` leads to the sign-in page afterwards |
| 1.4 Three more starts | Works. 2.5 seconds each, settings file unchanged |
| 1.5 File permissions | Works. Only the account, SYSTEM and administrators |
| 2.1 Folder window | Works. It came to the front. Cancel leads back without an error |
| 2.2 `Min räksmörgås & co` | Works in Chrome, Edge 159 and Firefox 162 |
| 2.3 Renamed folder | Works. The message names the folder, and the application kept running |
| 2.4 Special folders | Path of 311 characters: works. On computers where Windows does not allow long paths, which is the standard, such files were left out without a word. Fixed. OneDrive files that are only online and a project on a USB drive: **not tested** |
| 2.5 `C:\` and the user folder | `C:\` was refused in the window. The user folder is refused in the automatic test |
| 3.1 Stop and Start from the shortcuts | Works. Stopping takes 12 seconds, starting 12 seconds. The application that was stopped by hand stayed stopped |
| 3.2 Quit Docker Desktop | Works. Everything was back 26 seconds after opening the shortcut |
| 3.3 Port 80 in use | Works. Start names the program, Repair takes port 8080, and the addresses contain it. Tested with an ordinary program after the first start, not with IIS |
| 3.4 Automatic start | Works. After a restart, all services and applications were running 33 seconds after signing in, the folder helper after 39 seconds, without a click. The application that was stopped by hand stayed stopped |
| 3.5 Sleep | **Not tested.** Skipped |
| 3.6 Memory, processor, disk | Matches Windows: 14.7 and 14.5 GB of free memory, 4 and 3 percent, 270.2 GB of free disk space |
| 4.1 Home network, phone | **Not tested with a phone.** Through the network address of the computer, the opened application answered |
| 4.2 Other ports | Through the network address of the computer: 8000, 80 and 443 closed, an unused port of an application gives no answer |
| 4.3 Trusted HTTPS | Did not work at all, fixed. Windows asks, Chrome and Edge show the page without a warning, and the certificate can be removed again |
| 4.4 Cloudflare | **Not tested.** It needs an account and a domain |
| 5.1 Backup to a folder | Works |
| 5.2 Drive missing | Works. The overview reports it, and the copy followed by itself 16 minutes later. A temporary drive letter stood for the USB drive, no drive was unplugged |
| 5.3 Restore as a copy | Works |
| 5.4 On another computer | Works on the same computer: everything removed, installed again with new keys, file opened, password entered, project restored. The wrong password is refused. A second computer or Windows account was not used |
| 6.1 Project that stops at once | Works. The page explains it. The notification was sent, but notifications are switched off in this Windows, so **nobody has seen one yet** |
| 6.2 End-to-end tests | All 20 pass. Run with Node.js 24 |
| 7.1 Uninstall and install again | Works. 11 seconds. Running applications were back after about 20 more seconds. One problem fixed: an application that was stopped by hand could not be started any more |
| 7.2 Uninstall with DELETE | Works. No container, volume, network or image of Vcloudrunner is left. The images and volumes of other projects were unchanged |

In addition: the diagnostics file contains none of the secrets, an update keeps applications and settings,
and the platform ran for ten hours without a warning in the log of the deployment service.

### Found and fixed

1. **Every address answered "403" after a restart.** The proxy joins the network of every project. After a
   restart, Docker Desktop leads published ports through any one of the networks of a container. The proxy
   then took the person for a hosted application. Deleting that one project would have cut off every address.
   The ports now belong to the service `edge`, see [architecture](architecture.md#listeners).
2. **Trusting secure addresses** failed with "UI is not allowed in this operation".
3. **A question of the Windows firewall about PowerShell** at the first start, caused by the check for free ports.
4. **Cleaning up** would have deleted 37 images of an earlier installation, because it only looked at names.
5. **The API and the deployment service** ended when the platform database restarted.
6. **Deleting a project** failed when the regular check attached its network again at that moment.
7. **Out of memory at the start** was reported as "not ready", because Docker forgets the reason as soon as it
   restarts the application.
8. **An application that was stopped by hand** could not be started after uninstalling and installing again.
9. **Long paths, VPN addresses, an invisible question at the automatic start**, and some misleading messages.

Tests cover all of these except 2, which needs a person to confirm the warning of Windows, and the invisible
question.

### Still open after the desktop PC

The laptop has since answered some of these, see [its results](#results-on-the-laptop-with-windows-10-from-24-december-2026).

- An answer of the real Claude in the assistant: seen on the laptop since, see below. Tested before that, on the desktop PC in a separate installation: the
  real program (2.1.355) with a stand-in for Anthropic's server. It repaired a project in a copy, the change was
  confirmed, undone and confirmed again, and the project ran after the update. It was refused files outside the
  copy, and neither a value from `.env` nor one typed into a card reached it
- Steps of the assistant that were only tested without a running platform: going back to a version, updates from Git,
  Redis, restoring a backup, creating a project from Git, cancelling a deployment that is running. The other 25 kinds
  of steps were confirmed against the running platform
- A phone or another device, with the network set to private in Windows
- A Cloudflare tunnel with a real domain
- A notification that somebody sees
- Applications after the computer has slept
- Files in OneDrive that are only online, a real USB drive that is unplugged, IIS on port 80
- A computer without Docker Desktop, Windows 10, a second Windows account
- Docker Desktop installed for one user, which its installer suggests now. Here it was installed for all users

## Results on the laptop with Windows 10, from 24 December 2026

The first Windows 10 computer. Only what the desktop PC could not show is checked here. "Works" means that
it was seen working on this laptop.

| | |
|---|---|
| Windows | Windows 10 Home 22H2, build 19045.6466. Windows 11 is not possible officially: the processor is not supported |
| Docker Desktop | 4.103.0 (engine 29.10.2, Compose 5.8.1), installed for all users, WSL 3.0.5 |
| Computer | Acer Predator G9-793, Intel Core i7-7700HQ, 8 processors, 8 GB of memory, Wi-Fi |

| Step | Result |
|---|---|
| Automatic tests of the launcher (`test:windows`) | All 35 pass, 19 of them added on this laptop |
| 1.2 First start, Docker Desktop closed | Works. Less than 4 minutes including the start of Docker Desktop, downloads and builds. All 8 services were healthy, the shortcuts exist. Only 0.2 GB of memory was free at the lowest point |
| 1.3 Account | Works. `/register` leads to the sign-in page afterwards |
| 1.5 File permissions | Works. Only the account, SYSTEM and administrators |
| 2.1 Folder window, first project | Works. A small Node.js project was chosen in the window and deployed in 44 seconds. The folder that it named for its data is kept |
| 3.4 Automatic start | Works. After a restart, all services and the application ran 52 seconds after signing in, the folder helper after 65 seconds. The saved data was still there. After a later restart by Windows Update, the services and applications came back, but **the folder helper did not**, see "Found on the laptop", 5 |
| 3.5 Sleep | **Not tested.** Decision of the owner: this laptop is not going to sleep |
| 4.1 Home network, phone | Works. With the Wi-Fi set to private in Windows, the opened application appeared on a phone. The firewall allows Docker Desktop on private networks and blocks it on public ones |
| A real project, home network, another computer | Works. A browser game with its server (Node.js, WebSocket, PostgreSQL and Redis, built from a Dockerfile) was deployed from a folder in about 90 seconds. The owner opened it on the main computer, signed in and joined a run, which the log of the server confirms. It uses about 210 MB of memory with one player |
| 4.2 Other ports | Works. The phone got no answer on ports 8000 and 80 |
| Update from GitHub without Git | Works with a copy of an earlier version: it was the same as the newest one afterwards, and a private file in it was kept. **Not seen yet** with the real installation |
| New commits for a project folder | Works with a separate test server and copies of folders: new commits arrived, also from a private repository on GitHub with the sign-in of the owner. Own work was kept, a missing connection was explained, and the buttons after a failure worked. The page said correctly whether there was something new, also after a setting was changed. **Not seen yet:** a window that asks for the sign-in, a computer that only has the Git of GitHub Desktop, and the real installation |
| Assistant with the real Claude | Works. Claude Code 2.1.358 with a Pro plan. A question in the dashboard about the whole installation got a correct answer. Suggested steps came back for a made-up example, in 5 seconds. **Not tested here:** confirming a step, and changes to code |
| 4.4 Cloudflare | **Not tested.** Decision of the owner: not now |
| 5.1 Backup to a folder | Works. A real USB drive (FAT, 0.5 GB), chosen as a whole drive. The file is encrypted and can be opened with the recovery password. Daily backups are switched on, but none has run by itself yet |
| 5.2 Drive missing | **Not tested** with this USB drive |
| 5.3 Restore as a copy | Works. The copy ran 3 seconds after the restore began, with the same data in a storage of its own. It can only be opened on this computer, although the original is open to the home network |
| 5.4 On another computer | **Not tested.** The recovery password has not been used to open a file yet |
| 6.1 Project that stops at once | Works. An update that fails left the earlier version and its data in place, and the page explains it. The application was away for 4 seconds, because it keeps files. **The notification was seen**, up to a minute after the failure. Windows shows it under the name Windows PowerShell, which is easy to overlook |

### Found on the laptop

1. **A wrong sentence after a failed update.** The page said that visitors notice nothing, although a project that keeps
   files pauses for some seconds. Corrected in `failure-panel.tsx`, **not built or tested yet**.
2. **Notifications carry the name Windows PowerShell.** The owner did not recognise the first one.
   Corrected on 25 December: they carry the name Vcloudrunner. Seen in the list that Windows keeps of them.
3. **A forgotten password locked the owner out.** Added: "More actions", Set a new password for the dashboard. Used for
   real on this laptop: the password was changed, and earlier sign-ins ended.
4. **8 GB of memory is tight.** 0.2 GB was free while preparing, about 1 GB with one small application.
5. **The launcher stopped with "You cannot call a method on a null-valued expression".** It recognises the folder helper
   by its process number and start time. After a restart, Windows had given the number to a process of its own, and
   hides the start time of those. The automatic start failed without anyone seeing it, so the helper was missing for six
   hours, and starting by hand showed the message. Corrected in `Integration.ps1`, with a test that failed before.
   Starting with the desktop shortcut then brought the helper back, with the same old number still saved.
6. **A failed automatic start is invisible.** Its window is hidden and nothing is written down. Corrected on
   25 December with a notification and `start.log`, **not seen yet** at a real failed start.
7. **The address on top of a project only worked on the laptop itself.** The owner tried it on another computer.
   Corrected on 25 December.
8. **The backup drive would have been full after three more nights**, without a way to make room. Corrected on
   25 December. The limit was not reached for real.

### Still open on the laptop

- The automatic start after another restart, with correction 5
- A Cloudflare tunnel, and applications after sleeping
- A backup file opened with the recovery password, a backup while the USB drive is missing, the first automatic backup
- The first start without Docker Desktop, and Docker Desktop installed for one user
- OneDrive files that are only online, IIS on port 80, a second Windows account

## Procedure

Use a computer or a Windows account without important Docker data. Note the Windows version, the Docker
Desktop version and the result of each step. It takes about an hour, plus downloads.

The automatic tests need no installation and change nothing on the computer:

```powershell
npm run test:windows
```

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

1. Create `D:\Kod\Min räksmörgås & co` (or on C:) with an `index.html`. Add application, Choose folder.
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
2. Run the end-to-end tests. They need Node.js 22 or newer and an installation without the folder helper:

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

1. "More actions", Advanced, Remove Vcloudrunner, press Enter at the question. Install again. **Expected:** everything is back.
2. The same, and type DELETE. **Expected:** nothing with these labels is left, and other Docker data is
   untouched:

```powershell
docker ps -a --filter label=vcloudrunner.managed=true
```

```powershell
docker volume ls --filter label=com.docker.compose.project=vcloudrunner
```
