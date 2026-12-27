# When something does not work

First steps that solve most problems:

1. Read what the dashboard says. For failed deployments it explains the reason and what to do.
2. Start menu, **Vcloudrunner - More actions**, **Repair**. It keeps applications, data and settings. Under **Advanced** there,
   **Check the installation** shows what is wrong without changing anything.

## Installing and starting

| What you see | What to do |
|---|---|
| "WSL is not installed or is an old version" | Open PowerShell as administrator, enter `wsl --install` (or `wsl --update`) and restart the computer |
| "Docker Desktop is not running" | Start Docker Desktop from the Start menu and wait until it says that the engine is running |
| Docker Desktop reports that virtualization is off | It is switched on in the BIOS/UEFI of the computer. Search for the name of your computer and "enable virtualization" |
| "Docker Desktop is set to Windows containers" | Right-click the Docker icon near the clock, choose **Switch to Linux containers** |
| "A network port is in use" | Choose **Repair**. Vcloudrunner takes another port. The addresses then contain a number, such as `http://shop.localhost:8080` |
| "Data of an earlier installation exists, but its settings file is missing" | Put your copy of `vcloudrunner.env` back, or see [After a broken disk](backups.md#after-a-broken-disk). New keys would make the old data unreadable, so Vcloudrunner does not create them |
| "The download was interrupted" | Check the internet connection and start again. Finished parts are kept |
| The desktop shortcut does nothing after you moved the program folder | Double-click **Vcloudrunner.cmd** in the new place once and choose **Repair** |
| Update says that program files were changed on this computer | Somebody edited files in the program folder. To get new versions again, download Vcloudrunner anew and replace the contents of the folder. Settings and data are not in it |
| Vcloudrunner itself behaves strangely since an update | "More actions", **Advanced**, **Go back to the version before the last update**. The version before the update returns, and your data stays |

## Folders

| What you see | What to do |
|---|---|
| "The folder helper is not running" | Double-click **Vcloudrunner** on the desktop. The helper opens the folder window and copies the files |
| No window opens after **Choose folder** | It may be behind the browser. Minimise other windows, or press Alt+Tab |
| "No supported type of application was found" | Choose the folder that directly contains `package.json`, `index.html` or a `Dockerfile` |
| "The folder does not exist any more" | Choose it again in the menu (⋯) with **Change folder and update** |
| "This is a whole drive" | Choose the folder of one project |
| "The new version would overwrite changes in this folder" | Files were changed here and in the online repository. Save yours in a commit or undo them in your Git program, for example GitHub Desktop. **Update with the folder as it is** leaves the new commits out |
| "Did not give access to the repository" | Choose **Try again**. If a window of Git asks you to sign in, use an account that may read the repository |
| "Could not be written into the folder" | A program has a file open. Close editors and running development servers, then try again |
| An update does not get new commits, and says nothing about it | The branch that is open in the folder does not exist online, or does not follow the online one. Publish the branch in your Git program |

## Deploying

| What you see | What to do |
|---|---|
| "A setting is missing" | Add the named setting under **Settings**, then try again |
| "A file or package is missing", but it works on your computer | Linux distinguishes `Header.jsx` and `header.jsx`. Compare the capitals in the import with the file name |
| "The list of installed packages is out of date" | Run `npm install` in the project folder and update |
| "The build ran out of memory" | Stop other applications, or [give Docker more memory](guide.md#memory-and-disk-space) |
| "The application needs more memory" | Raise the limit under **Settings** |
| "The application did not start correctly" | Read its last messages. Often a setting is wrong or the port differs. Applications should listen on the port in the setting `PORT` and on all addresses (`0.0.0.0`), not only on `localhost` |
| "A change to the database failed" | A migration stopped. The message names it. The old version keeps running |
| An update shows the old content | Reload the page with Ctrl+F5. If that does not help, **Rebuild without cache** |
| No notification appears when an update fails | Windows Settings, System, Notifications: they have to be switched on, also for Vcloudrunner |

## Opening an application

| What you see | What to do |
|---|---|
| "This site can't be reached" for `http://name.localhost` | Use Chrome, Edge or Firefox. Some other programs do not know these addresses |
| "… is not running" | Start it in the dashboard |
| "No application here" | The project was renamed or deleted. Open it from the dashboard |
| A warning about the certificate for `https://name.localhost` | "More actions", **Advanced**, **Trust secure addresses**, choose Yes in the security warning of Windows, then restart the browser. Firefox keeps its own list, see the text in that window |
| A phone cannot open the address | Same Wi-Fi? No guest network? Home network switched on in "More actions"? Connection set to **Private network** in Windows? |
| It worked yesterday, and today the phone cannot find it | The router gave your computer another address. The current one is shown under **Access** |
| You forgot the password of the dashboard, or your password manager lost it | "More actions", **Advanced**, **Set a new password for the dashboard**. Projects and data are kept |
| Signing in works on the computer, but not on the phone | The application only allows sign-in over a secure connection. Use the internet access instead |

## Internet access

| What **Check** says | What to do |
|---|---|
| The domain does not lead anywhere yet | Add it to the tunnel at Cloudflare. New entries can take some minutes |
| No connection to this computer | Is the tunnel on? Is the service at Cloudflare `http://caddy:8081`? |
| Leads to something else | Is the project set to **Internet**? Is there an old entry for the domain at Cloudflare? |
| The tunnel stays at "starting" | Create a new token at Cloudflare. Choose **Internet access** twice: once to switch it off, once to enter the new token |

## Backups

| What you see | What to do |
|---|---|
| "The backup folder is not available" | Connect the drive. The copy is made within 15 minutes, or choose **Copy now** in the backup |
| "This password does not open the backup" | It is the recovery password that was set when this backup was made, not your sign-in password. Changing it only affects newer backups |
| "Made without a recovery password" | Only the installation that made it can open it |
| "Do not rely on this backup" | Make a new one. If it happens again, check the disk of the computer |

## Assistant

| What you see | What to do |
|---|---|
| "Claude Code is not installed on this computer" | Follow the two steps on the page. An installation inside WSL does not count |
| PowerShell does not know `claude` | Open it again. If that does not help: `& "$env:USERPROFILE\.local\bin\claude.exe" auth login` |
| "Claude Code is not signed in" although you use the Claude app | The app has a sign-in of its own. Enter `claude auth login` in PowerShell once |
| "billed per use, not with a Claude plan" | Enter `claude auth login` and choose the account with your Claude plan |
| "Claude needed more steps than one question may take" | Ask for a smaller part, for example one error at a time |
| "The project folder could not be read" in an answer | The folder was moved, or the project is too large to copy. Update the project once and choose the folder again |
| "was changed in the meantime" | You or a program saved the file after the assistant read it. Nothing was changed. Ask again |
| Undo is refused | The file was changed after the assistant changed it. Use Git, or change it by hand |
| "Your Claude plan has reached its limit" | Wait until the time in the message. Other uses of Claude count towards the same limits |
| "No answer arrived in time" | Restart Vcloudrunner from the Start menu. This also happens when the folder helper is older than the dashboard |

## An application cannot reach something at home

| What you see | What to do |
|---|---|
| `EHOSTUNREACH` or "No route to host" with an address such as 192.168.1.10, or `host.docker.internal` | Applications are kept away from devices in your home. If this one needs it, open **Access** and tick **This application may use other devices in my home** |
| "This protection does not work right now" under Access | Choose **Restart** in the Vcloudrunner menu. If it stays, save the diagnostic information |

## After a restart

Sign in to Windows and give it a few minutes. Docker Desktop has to start first. If applications stay
off, double-click **Vcloudrunner**. To avoid that, switch on the automatic start.

## Asking for help

"More actions", **Advanced**, **Save diagnostic information**, creates a text file with the state of all parts.
Passwords and keys of this installation are removed. Look through it before you give it to somebody:
it contains the name of your computer, of folders and of projects.
