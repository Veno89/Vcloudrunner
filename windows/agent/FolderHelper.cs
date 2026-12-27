// Vcloudrunner folder helper.
//
// Compiled at start by Windows PowerShell 5.1, so this file is limited to C# 5 and ASCII.
// It only makes outgoing requests to the platform on this computer. The platform can ask it to:
//   - let the person choose a project folder, or copy one that was chosen before
//   - get new commits into such a folder first, when it belongs to a Git repository
//   - let the person choose the backup folder, and store backups in it
//   - let the person choose a backup file from another computer
//   - show a notification
//   - answer a question with the Claude Code program of the person, which may read and change a copy
//     of the project folder, but not the folder itself
//   - put changes from such a copy into the project folder after the person confirmed them, or undo them
// Folder ids are created here and mapped to paths in a private file, so no caller can name a path.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
#if WINDOWS_DESKTOP
using System.Windows.Forms;
using Microsoft.Win32;
#endif

namespace Vcloudrunner
{
    public class HelperException : Exception
    {
        public readonly string Code;
        public HelperException(string code, string message) : base(message) { Code = code; }
    }

    public static class FolderHelper
    {
        const long MaxTotalBytes = 2L * 1024 * 1024 * 1024;
        const int MaxFiles = 60000;
        static string baseUrl;
        internal static string DashboardAddress { get { return baseUrl.Replace("127.0.0.1", "localhost"); } }
        static string token;
        static string home;
        static string programFolder;
        static readonly bool OnWindows = Environment.OSVersion.Platform == PlatformID.Win32NT;

        public static void Run(string url, string agentToken, string homePath, string helperFolder)
        {
            if (string.IsNullOrEmpty(agentToken)) throw new HelperException("NO_TOKEN", "The settings file contains no HOST_AGENT_TOKEN.");
            baseUrl = url;
            token = agentToken;
            home = homePath;
            programFolder = helperFolder;
            ServicePointManager.Expect100Continue = false;
            Log("started");

            // Holding the lock file open makes a second helper stop by itself.
            using (new FileStream(Path.Combine(home, "agent.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
            {
                int failures = 0;
                Outage outage = new Outage();
                while (true)
                {
                    try
                    {
                        Dictionary<string, string> task = Poll();
                        failures = 0;
                        outage.End();
                        if (task != null) using (new System.Threading.Timer(delegate { SayAlive(); }, null, AliveInterval, AliveInterval)) Handle(task);
                    }
                    catch (Exception error)
                    {
                        // The platform restarts from time to time. Wait a little longer each time.
                        failures++;
                        if (failures == 3 || failures % 200 == 0) Log("platform not reachable: " + error.Message);
                        int pause = Math.Min(15000, 1000 * failures);
                        Thread.Sleep(pause);
                        if (outage.IsWorthSaying(pause))
                            Notifications.Show("Vcloudrunner is not running", "Your applications cannot be opened at the moment. Double-click Vcloudrunner on the desktop to start it.");
                    }
                }
            }
        }

        // A window that waits for the person, or a large copy, must not look like a helper that is gone.
        const int AliveInterval = 10000;

        static void SayAlive()
        {
            try { Send("POST", "/alive", HostInformation.ToJson(), 5000); }
            catch (Exception) { } // The next message tells.
        }

        // The version in the program folder, the one that the person went back from, and the day when the
        // ready-made programs were last renewed.
        internal static string DescribeVersion()
        {
            return ",\"programVersion\":" + Json(ReadVersion("program.txt")) + ",\"skippedVersion\":" + Json(ReadVersion("skipped-update.txt"))
                + ",\"programsCheckedAt\":" + Json(ReadFirstLine("programs-checked.txt", "^[0-9]{4}-[0-9]{2}-[0-9]{2}$"));
        }

        static string ReadVersion(string name) { return ReadFirstLine(name, "^[0-9a-f]{40}$"); }

        static string ReadFirstLine(string name, string pattern)
        {
            try
            {
                using (StreamReader reader = new StreamReader(Path.Combine(home ?? "", name)))
                {
                    string line = (reader.ReadLine() ?? "").Trim();
                    return Regex.IsMatch(line, pattern) ? line : null;
                }
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
        }

        // ---- Talking to the platform ----

        internal static HttpWebRequest CreateRequest(string method, string path, int timeout)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(baseUrl + "/agent/v1" + path);
            request.Method = method;
            request.Timeout = timeout;
            request.ReadWriteTimeout = timeout;
            request.Proxy = null;
            request.KeepAlive = false;
            request.Headers["Authorization"] = "Bearer " + token;
            return request;
        }

        internal static string Send(string method, string path, string json, int timeout)
        {
            HttpWebRequest request = CreateRequest(method, path, timeout);
            byte[] body = Encoding.UTF8.GetBytes(json);
            request.ContentType = "application/json";
            request.ContentLength = body.Length;
            using (Stream stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            return ReadResponse(request);
        }

        internal static string ReadResponse(HttpWebRequest request)
        {
            try
            {
                using (WebResponse response = request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
            }
            catch (WebException error)
            {
                HttpWebResponse response = error.Response as HttpWebResponse;
                if (response == null) throw;
                using (response)
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    string text = reader.ReadToEnd();
                    Match message = Regex.Match(text, "\"message\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                    throw new HelperException("REJECTED", message.Success ? Regex.Unescape(message.Groups[1].Value) : "The platform answered with error " + (int)response.StatusCode);
                }
            }
        }

        static Dictionary<string, string> Poll()
        {
            // The answer is a list of "name=value" lines, or empty when there is nothing to do.
            string answer = Send("POST", "/poll", HostInformation.ToJson(), 60000);
            Dictionary<string, string> task = new Dictionary<string, string>();
            foreach (string line in answer.Split('\n'))
            {
                int separator = line.IndexOf('=');
                if (separator > 0) task[line.Substring(0, separator)] = line.Substring(separator + 1).Trim();
            }
            return task.ContainsKey("id") ? task : null;
        }

        static void Handle(Dictionary<string, string> task)
        {
            string id = task["id"];
            string resultPath = "/tasks/" + id + "/result";
            List<string> removed = new List<string>();
            try
            {
                if (!Regex.IsMatch(id, "^[0-9a-f-]{36}$")) throw new HelperException("BAD_TASK", "Unknown task.");
                string folderId, kind;
                task.TryGetValue("folderId", out folderId);
                if (task.TryGetValue("kind", out kind) && kind.Length > 0)
                {
                    if (kind == "notify") { Notifications.Show(task["title"], task["text"]); return; }
                    if (kind == "ask-assistant") { Assistant.Start(id, home, programFolder, folderId); return; }
                    if (kind == "apply-changes" || kind == "undo-changes")
                    {
                        resultPath = "/assistant-changes/" + id + "/result";
                        if (kind == "apply-changes") StoredChanges.Apply(home, task["change"]);
                        else StoredChanges.Undo(home, task["change"]);
                        Send("POST", resultPath, "{\"status\":\"done\"}", 60000);
                        return;
                    }
                    resultPath = "/backup-tasks/" + id + "/result";
                    string status = Backups.Handle(kind, id, folderId, task, home, removed);
                    Send("POST", resultPath, "{\"status\":\"" + status + "\"" + DescribeRemoved(removed) + "}", 60000);
                    return;
                }

                string path;
                if (string.IsNullOrEmpty(folderId))
                {
                    path = FolderDialog.Choose("Choose the folder of your project");
                    if (path == null)
                    {
                        Send("POST", "/tasks/" + id + "/result", "{\"status\":\"cancelled\"}", 30000);
                        return;
                    }
                    folderId = ChosenFolders.Remember(home, path);
                }
                else
                {
                    path = ChosenFolders.Find(home, folderId);
                    if (path == null) throw new HelperException("FOLDER_UNKNOWN", "This folder was not chosen on this computer. Choose it again.");
                }

                CheckFolder(path);
                NewChanges changes = null;
                if (task.ContainsKey("fetchChanges")) changes = Repository.Update(path, delegate() { Send("POST", "/tasks/" + id + "/fetching", "{}", 30000); }, delegate() { return IsWanted("/tasks/" + id); });
                Send("POST", "/tasks/" + id + "/folder", "{\"folderId\":" + Json(folderId) + ",\"name\":" + Json(FolderName(path)) + ",\"path\":" + Json(path) + "}", 30000);
                Copy(id, path, task.ContainsKey("dockerIgnore"), changes);
            }
            catch (Exception error)
            {
                HelperException known = error as HelperException;
                Log("task failed: " + error.GetType().Name + ": " + error.Message);
                string code = known != null ? known.Code : "COPY_FAILED";
                string message = known != null ? known.Message : "This did not work: " + error.Message;
                try { Send("POST", resultPath, "{\"status\":\"failed\",\"code\":" + Json(code) + ",\"message\":" + Json(message) + DescribeRemoved(removed) + "}", 30000); }
                catch (Exception sendError) { Log("could not report the problem: " + sendError.Message); }
            }
        }

        // The person may have stopped it. Asking also tells the platform that the helper is still there.
        internal static bool IsWanted(string taskPath)
        {
            try { ReadResponse(CreateRequest("GET", taskPath, 10000)); return true; }
            catch (HelperException) { return false; }
            catch (Exception) { return true; } // Not reachable for a moment.
        }

        static string DescribeRemoved(List<string> names)
        {
            return names.Count == 0 ? "" : ",\"removed\":[" + string.Join(",", names.ConvertAll<string>(Json).ToArray()) + "]";
        }

        static string FolderName(string path)
        {
            string name = new DirectoryInfo(path).Name;
            return name.TrimEnd('\\', '/', ':');
        }

        internal static void CheckFolder(string path)
        {
            string root = Path.GetPathRoot(path);
            if (OnWindows && !string.IsNullOrEmpty(root) && !root.StartsWith("\\\\") && !Directory.Exists(root))
                throw new HelperException("DRIVE_MISSING", "The drive " + root + " is not connected. Connect it and try again.");
            if (!Directory.Exists(path))
                throw new HelperException("FOLDER_MISSING", "The folder " + path + " does not exist any more. It may have been moved or renamed.");
            if (OnWindows && string.Equals(path.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                throw new HelperException("FOLDER_NOT_ALLOWED", "This is a whole drive. Choose the folder of one project.");
            foreach (Environment.SpecialFolder folder in new[] { Environment.SpecialFolder.UserProfile, Environment.SpecialFolder.Windows, Environment.SpecialFolder.ProgramFiles })
            {
                string special = Environment.GetFolderPath(folder);
                if (special.Length > 0 && string.Equals(path.TrimEnd('\\', '/'), special.TrimEnd('\\', '/'), StringComparison.OrdinalIgnoreCase))
                    throw new HelperException("FOLDER_NOT_ALLOWED", "This folder holds much more than one project. Choose the folder of the project itself.");
            }
            try { Directory.GetFileSystemEntries(path); }
            catch (UnauthorizedAccessException) { throw new HelperException("ACCESS_DENIED", "Windows does not allow reading the folder " + path + "."); }
        }

        static void Copy(string id, string path, bool dockerIgnore, NewChanges changes)
        {
            FolderScan scan = new FolderScan(path, MaxFiles, MaxTotalBytes, dockerIgnore);
            Log("copying " + scan.Files.Count + " files");

            HttpWebRequest request = CreateRequest("PUT", "/tasks/" + id + "/content", 30 * 60 * 1000);
            request.ContentType = "application/gzip";
            request.SendChunked = true;
            request.AllowWriteStreamBuffering = false;
            request.Headers["X-Folder-Files"] = scan.Files.Count.ToString(CultureInfo.InvariantCulture);
            request.Headers["X-Folder-Bytes"] = scan.TotalBytes.ToString(CultureInfo.InvariantCulture);
            request.Headers["X-Folder-Withheld"] = scan.Withheld.ToString(CultureInfo.InvariantCulture);

            int unreadable = 0;
            try
            {
                using (Stream stream = request.GetRequestStream())
                using (GZipStream gzip = new GZipStream(stream, CompressionLevel.Fastest))
                {
                    TarWriter tar = new TarWriter(gzip);
                    foreach (ScannedFile file in scan.Files) if (!tar.TryAdd(file)) unreadable++;
                    tar.Finish();
                }
            }
            catch (WebException) { ReadResponse(request); throw; }
            catch (IOException)
            {
                // The platform stops reading when it refuses the copy. Its answer explains why.
                ReadResponse(request);
                throw;
            }
            ReadResponse(request);
            Send("POST", "/tasks/" + id + "/result", "{\"status\":\"done\",\"unreadable\":" + unreadable.ToString(CultureInfo.InvariantCulture)
                + (changes == null ? "" : ",\"newCommits\":" + changes.Commits.ToString(CultureInfo.InvariantCulture) + ",\"changedFiles\":" + changes.Files.ToString(CultureInfo.InvariantCulture)) + "}", 60000);
        }

        public static string Json(string value)
        {
            if (value == null) return "null";
            StringBuilder text = new StringBuilder("\"");
            foreach (char character in value)
            {
                if (character == '"' || character == '\\') text.Append('\\').Append(character);
                else if (character < ' ' || character > '~') text.Append("\\u").Append(((int)character).ToString("x4"));
                else text.Append(character);
            }
            return text.Append('"').ToString();
        }

        public static void Log(string message)
        {
            if (home == null) return; // Not running, only tested.
            try { File.AppendAllText(Path.Combine(home, "agent.log"), DateTime.Now.ToString("s") + " " + message + Environment.NewLine); }
            catch (IOException) { }
        }
    }

    // Counts only the time that this program itself waited. A computer that slept for a night has not been
    // without the platform for a night.
    public class Outage
    {
        const int Limit = 5 * 60 * 1000;
        int waited;
        bool said;

        public void End() { waited = 0; said = false; }

        // True once for each outage.
        public bool IsWorthSaying(int milliseconds)
        {
            waited += milliseconds;
            if (said || waited < Limit) return false;
            said = true;
            return true;
        }
    }

    public enum ProgramEnd { Finished, Stopped, TimedOut }

    public class ProgramResult
    {
        public ProgramEnd End;
        public int ExitCode;
        public string Output, Errors; // Null when it could not be read to its end.
    }

    // Other programs on this computer, used without a window.
    public static class Programs
    {
        static readonly Encoding WithoutMark = new UTF8Encoding(false);

        // Null when it is in none of the folders.
        public static string Find(string name, IEnumerable<string> folders)
        {
            if (Environment.OSVersion.Platform == PlatformID.Win32NT) name += ".exe";
            foreach (string folder in folders)
            {
                try
                {
                    string path = Path.Combine(folder.Trim().Trim('"'), name);
                    if (Path.IsPathRooted(path) && File.Exists(path)) return path;
                }
                catch (ArgumentException) { }
            }
            return null;
        }

        // Where the console uses UTF-8, .NET would put an invisible mark in front of what a program gets to read.
        static void AvoidMark()
        {
            try { if (Console.InputEncoding.GetPreamble().Length > 0) Console.InputEncoding = WithoutMark; }
            catch (IOException) { } // There is no console, and then no mark either.
        }

        public static ProcessStartInfo Describe(string program, string arguments, string folder)
        {
            ProcessStartInfo info = new ProcessStartInfo(program, arguments);
            info.WorkingDirectory = folder;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            AvoidMark();
            info.RedirectStandardInput = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.StandardOutputEncoding = Encoding.UTF8;
            info.StandardErrorEncoding = Encoding.UTF8;
            return info;
        }

        public static ProgramResult Run(ProcessStartInfo info, string input, int seconds, Func<bool> isWanted)
        {
            using (Process process = Process.Start(info))
            {
                // Read before writing, or both sides could wait for each other.
                Task<string> output = process.StandardOutput.ReadToEndAsync();
                Task<string> errors = process.StandardError.ReadToEndAsync();
                try
                {
                    byte[] bytes = WithoutMark.GetBytes(input);
                    process.StandardInput.BaseStream.Write(bytes, 0, bytes.Length);
                    process.StandardInput.Close();
                }
                catch (IOException) { } // It ended early. What it printed explains why.

                Stopwatch time = Stopwatch.StartNew();
                long nextCheck = 5000;
                while (!process.WaitForExit(500))
                {
                    bool stopped = false;
                    if (isWanted != null && time.ElapsedMilliseconds > nextCheck)
                    {
                        stopped = !isWanted();
                        nextCheck = time.ElapsedMilliseconds + 5000;
                    }
                    if (!stopped && time.ElapsedMilliseconds < seconds * 1000L) continue;
                    Stop(process);
                    return new ProgramResult { End = stopped ? ProgramEnd.Stopped : ProgramEnd.TimedOut };
                }
                return new ProgramResult { ExitCode = process.ExitCode, Output = output.Wait(5000) ? output.Result : null, Errors = errors.Wait(1000) ? errors.Result : null };
            }
        }

        // With the programs it started. A window of theirs, for example to sign in, would stay open.
        static void Stop(Process process)
        {
            try
            {
                if (Environment.OSVersion.Platform == PlatformID.Win32NT)
                {
                    ProcessStartInfo info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "taskkill.exe"), "/PID " + process.Id.ToString(CultureInfo.InvariantCulture) + " /T /F");
                    info.UseShellExecute = false;
                    info.CreateNoWindow = true;
                    using (Process killer = Process.Start(info)) killer.WaitForExit(10000);
                }
                if (!process.HasExited) process.Kill();
                process.WaitForExit(5000);
            }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
        }
    }

    public class NewChanges
    {
        public int Commits, Files;
    }

    // Gets new commits into a project folder that belongs to a Git repository, with the Git program and
    // the sign-in of the person. It only moves forward: work that exists only in the folder is never
    // overwritten or combined with anything. In such a case nothing changes, and the person is told.
    public static class Repository
    {
        const int QuickSeconds = 60;
        const int LongSeconds = 5 * 60;
        // No hooks of the folder, no program that checks signatures, nothing that goes on in the background, and unfinished work stays where it is.
        const string Options = "-c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.ext.allow=never -c gc.auto=0 -c maintenance.auto=false"
            + " -c merge.verifySignatures=false -c log.showSignature=false -c merge.autoStash=false -c core.quotePath=false -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60 --literal-pathspecs ";
        // Settings that start a program or write to another place. A folder from somebody else could bring them along.
        static readonly Regex UnsafeSetting = new Regex(@"^(core\.(sshcommand|askpass|gitproxy|worktree|alternaterefscommand)|credential\.(.*\.)?helper|filter\..*\.(clean|smudge|process)|remote\..*\.(uploadpack|vcs)|merge\..*\.driver)$", RegexOptions.IgnoreCase);
        static readonly Regex LargeFileStorage = new Regex(@"^git-lfs (clean|smudge|filter-process)( --)?( %f)?$");

        // Null when the folder does not follow an online repository.
        public static NewChanges Update(string folder, Action fetching, Func<bool> isWanted) { return Update(folder, ProgramFolders(), fetching, isWanted); }

        public static NewChanges Update(string folder, IEnumerable<string> programFolders, Action fetching, Func<bool> isWanted)
        {
            if (!MayFollow(folder)) return null;
            string git = Programs.Find("git", programFolders);
            if (git == null) throw Problem("This folder belongs to a Git repository, but Git is not installed on this computer. So it is not known whether there are new changes.");

            // Nothing is listed when the folder only lies inside the repository of something else.
            ProgramResult content = Run(git, folder, "ls-tree --name-only HEAD .", QuickSeconds);
            if (content.ExitCode != 0 && content.Errors.Contains("dubious ownership")) throw Problem("Git does not use this folder, because it belongs to another account of Windows.");
            if (content.ExitCode != 0 || content.Output.Trim().Length == 0) return null;
            if (Run(git, folder, "rev-parse --verify --quiet @{upstream}", QuickSeconds).ExitCode != 0) return null;
            string server = DescribeServer(Run(git, folder, "ls-remote --get-url", QuickSeconds).Output);
            // Before anything else: such a setting can also name another folder as the main one.
            CheckSettings(Require(Run(git, folder, "config --list --show-scope -z", QuickSeconds), server).Output);
            string root = Path.GetFullPath(Require(Run(git, folder, "rev-parse --show-toplevel", QuickSeconds), server).Output.Trim());

            fetching();
            ProgramResult fetch = Run(git, root, "fetch --quiet --no-recurse-submodules", LongSeconds, "", isWanted);
            if (fetch.End == ProgramEnd.Stopped) throw new HelperException("STOPPED", "The update was stopped.");
            if (fetch.End == ProgramEnd.TimedOut) throw Problem("New changes could not be fetched, because " + server + " did not answer in time. If a window asked you to sign in, sign in there and try again.");
            if (fetch.ExitCode != 0) throw Problem(DescribeFetchProblem(fetch.Errors, server));

            string[] counts = Require(Run(git, root, "rev-list --left-right --count HEAD...@{upstream}", QuickSeconds), server).Output.Trim().Split('\t');
            int own = int.Parse(counts[0], CultureInfo.InvariantCulture), theirs = int.Parse(counts[1], CultureInfo.InvariantCulture);
            if (theirs == 0) return new NewChanges();
            if (own > 0) throw Problem("The project was changed in this folder and on " + server + ", each without the changes of the other. Combine them with the program you use for Git. Nothing was changed.");
            NewChanges result = new NewChanges { Commits = theirs, Files = MoveForward(git, root, server) };
            FolderHelper.Log("fetched " + result.Commits + " new commits with " + result.Files + " changed files");
            return result;
        }

        // Returns the number of files that changed.
        static int MoveForward(string git, string root, string server)
        {
            string[] changes = Require(Run(git, root, "diff --no-renames --name-status -z HEAD @{upstream}", QuickSeconds), server).Output.Split('\0');
            HashSet<string> unsaved = ListDifferent(git, root);
            if (unsaved == null) throw Problem("New changes from " + server + " were not added, because Git cannot compare the files in the folder. Nothing was changed.");
            List<string> inTheWay = new List<string>(), earlier = new List<string>(), added = new List<string>();
            for (int index = 0; index + 1 < changes.Length; index += 2)
            {
                string name = changes[index + 1], path = Path.Combine(root, name.Replace('/', Path.DirectorySeparatorChar));
                if (unsaved.Contains(name)) inTheWay.Add(name);
                else if (changes[index] != "A") earlier.Add(name);
                else if (!File.Exists(path) && !Directory.Exists(path)) added.Add(path);
            }
            if (inTheWay.Count > 0) throw WouldOverwrite(inTheWay, server);

            ProgramResult merge = Run(git, root, "merge --ff-only --quiet --no-overwrite-ignore @{upstream}", LongSeconds);
            if (merge.ExitCode == 0) return changes.Length / 2;
            // New files of the person are found by Git, before it writes the first one.
            if (merge.Errors.Contains("would be overwritten by merge"))
            {
                foreach (string line in merge.Errors.Split('\n')) if (line.StartsWith("\t") && line.Trim().Length > 0) inTheWay.Add(line.Trim());
                throw WouldOverwrite(inTheWay, server);
            }

            // Git stops in the middle when a file is in use. The folder would then be a mixture of both
            // versions, and Git would take the new files for work of the person and refuse from then on.
            FolderHelper.Log("the new version could not be written: " + merge.Errors.Trim());
            bool restored = SetBack(git, root, earlier, added);
            Match file = Regex.Match(merge.Errors, "(?:unlink|create file|write file|open)[^'\\r\\n]*'([^'\\r\\n]+)'");
            throw Problem("The new version from " + server + " could not be written into the folder" + (file.Success ? ", because of " + file.Groups[1].Value : "")
                + ". Another program may be using it. Close it and try again." + (restored ? " Nothing was changed." : " Not all files could be set back. Check the folder with the program you use for Git."));
        }

        // Files whose content is not the one of the current commit. Null when Git cannot tell.
        static HashSet<string> ListDifferent(string git, string root)
        {
            ProgramResult result = Run(git, root, "diff --no-renames --name-only -z HEAD", QuickSeconds);
            return result.ExitCode == 0 ? new HashSet<string>(result.Output.Split('\0')) : null;
        }

        // Only gets files that were unchanged, or did not exist, before the new version was written.
        public static bool SetBack(string git, string root, List<string> earlier, List<string> added)
        {
            // Another program, such as a virus scanner, may look at a new file for a moment.
            for (int attempt = 0; attempt < 5; attempt++)
            {
                if (attempt > 0) Thread.Sleep(500);
                foreach (string path in added)
                {
                    try { StoredChanges.Write(root, path, null); }
                    catch (Exception error) { FolderHelper.Log("could not remove a new file: " + error.Message); }
                }
                // Git would also replace a file that only got a new date, and fail because it is in use.
                HashSet<string> different = ListDifferent(git, root);
                List<string> wrong = different == null ? earlier : earlier.FindAll(different.Contains);
                if (wrong.Count > 0)
                {
                    ProgramResult checkout = Run(git, root, "checkout --quiet HEAD --pathspec-from-file=- --pathspec-file-nul", LongSeconds, string.Join("\0", wrong.ToArray()), null);
                    if (checkout.ExitCode != 0) FolderHelper.Log("could not set back all files: " + checkout.Errors.Trim());
                    different = ListDifferent(git, root);
                }
                // What counts is what is there now.
                if (different != null && !earlier.Exists(different.Contains) && !added.Exists(File.Exists)) return true;
            }
            return false;
        }

        static HelperException WouldOverwrite(List<string> names, string server)
        {
            return Problem("The new version from " + server + " would overwrite changes in this folder: " + string.Join(", ", names.GetRange(0, Math.Min(5, names.Count)).ToArray())
                + (names.Count > 5 ? " and " + (names.Count - 5) + " more" : "") + ". Nothing was changed. Save them in a commit, or undo them, with the program you use for Git.");
        }

        static void CheckSettings(string settings)
        {
            string[] parts = settings.Split('\0');
            for (int index = 0; index + 1 < parts.Length; index += 2)
            {
                string[] setting = parts[index + 1].Split(new[] { '\n' }, 2);
                if ((parts[index] != "local" && parts[index] != "worktree") || !UnsafeSetting.IsMatch(setting[0])) continue;
                if (setting[0].StartsWith("filter.lfs.") && setting.Length == 2 && LargeFileStorage.IsMatch(setting[1])) continue;
                throw Problem("New changes were not fetched, because the repository in this folder has a setting that can start other programs: " + setting[0] + ". Fetch them with the program you use for Git.");
            }
        }

        // Most folders do not need Git at all, and then it does not have to be installed.
        static bool MayFollow(string folder)
        {
            for (DirectoryInfo place = new DirectoryInfo(folder); place != null; place = place.Parent)
            {
                string entry = Path.Combine(place.FullName, ".git");
                if (File.Exists(entry)) return true;
                if (!Directory.Exists(entry)) continue;
                try { return File.ReadAllText(Path.Combine(entry, "config")).Contains("[remote "); }
                catch (IOException) { return false; }
                catch (UnauthorizedAccessException) { return false; }
            }
            return false;
        }

        static List<string> ProgramFolders()
        {
            List<string> folders = new List<string>();
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            folders.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Git\\cmd"));
            folders.Add(Path.Combine(local, "Programs\\Git\\cmd"));
            folders.AddRange((Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator));
            // GitHub Desktop brings its own, one for each version that is still there.
            string desktop = Path.Combine(local, "GitHubDesktop");
            if (Directory.Exists(desktop)) foreach (string version in Directory.GetDirectories(desktop, "app-*")) folders.Add(Path.Combine(version, "resources\\app\\git\\cmd"));
            return folders;
        }

        static ProgramResult Run(string git, string folder, string arguments, int seconds) { return Run(git, folder, arguments, seconds, "", null); }

        static ProgramResult Run(string git, string folder, string arguments, int seconds, string input, Func<bool> isWanted)
        {
            ProcessStartInfo info = Programs.Describe(git, Options + arguments, folder);
            // Its messages are read here, so they have to be English. A window may ask for the sign-in, a terminal cannot.
            info.EnvironmentVariables["LC_ALL"] = "C";
            info.EnvironmentVariables["GIT_TERMINAL_PROMPT"] = "0";
            ProgramResult result = Programs.Run(info, input, seconds, isWanted);
            if (result.End == ProgramEnd.TimedOut || result.Output == null) result.ExitCode = -1;
            result.Output = result.Output ?? "";
            result.Errors = result.Errors ?? "";
            return result;
        }

        static ProgramResult Require(ProgramResult result, string server)
        {
            if (result.ExitCode != 0) throw Problem(DescribeFetchProblem(result.Errors, server));
            return result;
        }

        static HelperException Problem(string message) { return new HelperException("FETCH_FAILED", message); }

        public static string DescribeServer(string address)
        {
            Match host = Regex.Match(address.Trim(), @"^(?:[a-z+]+://)?(?:[^@/]+@)?([\w-]+(?:\.[\w-]+)+)[:/]", RegexOptions.IgnoreCase);
            if (!host.Success) return "the repository";
            string name = host.Groups[1].Value.ToLowerInvariant();
            return name == "github.com" ? "GitHub" : name == "gitlab.com" ? "GitLab" : name;
        }

        public static string DescribeFetchProblem(string errors, string server)
        {
            if (Regex.IsMatch(errors, "Could not resolve host|Failed to connect|Could not connect|Connection (timed out|refused|reset)|Operation too slow|Network is unreachable", RegexOptions.IgnoreCase))
                return "New changes could not be fetched, because " + server + " cannot be reached. Check the internet connection and try again.";
            if (Regex.IsMatch(errors, "could not read (Username|Password)|Authentication failed|Permission denied|Repository not found|error: 40[13]|Host key verification failed", RegexOptions.IgnoreCase))
                return "New changes could not be fetched, because " + server + " did not give access to the repository. Try again. If a window of Git asks you to sign in, use an account that may read this repository.";
            // An address may contain a password.
            Match reason = Regex.Match(Regex.Replace(errors, @"://[^@/\s']+@", "://"), @"^(?:fatal|error): (.+)$", RegexOptions.Multiline);
            return "New changes could not be fetched from " + server + "." + (reason.Success ? " Git reports: " + reason.Groups[1].Value.Trim().Substring(0, Math.Min(300, reason.Groups[1].Value.Trim().Length)) : "");
        }
    }

    // Answers questions with Claude Code, which the person installed and signed in to with their own plan.
    // It gets no settings, no connections and no way to run commands. When the question is about code, it
    // may use a copy of the project folder. Which program runs, and how, is decided here, not by the platform.
    public static class Assistant
    {
        const int AnswerSeconds = 180;
        const int CodeAnswerSeconds = 15 * 60;
        const int StatusSeconds = 30;
        static readonly object OneAtATime = new object();

        public static void Start(string id, string home, string programFolder, string folderId)
        {
            // An answer takes a while. Folder windows and backups must not wait for it.
            Thread thread = new Thread(delegate()
            {
                lock (OneAtATime) Answer(id, home, programFolder, folderId);
            });
            thread.IsBackground = true;
            thread.Start();
        }

        static void Answer(string id, string home, string programFolder, string folderId)
        {
            string result;
            WorkingCopy copy = null;
            try
            {
                string prompt = FolderHelper.ReadResponse(FolderHelper.CreateRequest("GET", "/assistant-tasks/" + id + "/prompt", 30000));
                string program = Find(ProgramFolders());
                if (!string.IsNullOrEmpty(folderId))
                {
                    try
                    {
                        copy = new WorkingCopy(home, id, folderId);
                        prompt += "\n\n" + copy.Describe();
                    }
                    // The question may be answered without the code as well.
                    catch (HelperException error) { prompt += "\n\nCode: The project folder could not be read. " + error.Message; }
                }
                string output = Ask(program, home, programFolder, prompt, copy, delegate() { return FolderHelper.IsWanted("/assistant-tasks/" + id); });
                result = "{\"status\":\"done\",\"output\":" + FolderHelper.Json(output) + (copy == null ? "" : copy.StoreChanges()) + "}";
            }
            catch (Exception error)
            {
                HelperException known = error as HelperException;
                FolderHelper.Log("the assistant failed: " + error.GetType().Name + ": " + error.Message);
                result = "{\"status\":\"failed\",\"code\":" + FolderHelper.Json(known != null ? known.Code : "CLAUDE_FAILED")
                    + ",\"message\":" + FolderHelper.Json(known != null ? known.Message : "Claude Code could not be used: " + error.Message) + "}";
            }
            finally { if (copy != null) copy.Remove(); }
            try { FolderHelper.Send("POST", "/assistant-tasks/" + id + "/result", result, 60000); }
            catch (Exception error) { FolderHelper.Log("could not deliver the answer: " + error.Message); }
        }

        // The usual folder first: a program that was just installed is not in the search path of a running helper.
        static List<string> ProgramFolders()
        {
            List<string> folders = new List<string>();
            folders.Add(Path.Combine(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".local"), "bin"));
            folders.AddRange((Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator));
            folders.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft\\WinGet\\Links"));
            return folders;
        }

        public static string Find(IEnumerable<string> folders)
        {
            string program = Programs.Find("claude", folders);
            if (program == null) throw new HelperException("NOT_INSTALLED", "Claude Code is not installed on this computer.");
            return program;
        }

        public static string Ask(string program, string home, string programFolder, string prompt, WorkingCopy copy, Func<bool> isWanted)
        {
            string instructions = Path.Combine(programFolder, "assistant-instructions.txt");
            string schema = Path.Combine(programFolder, "assistant-answer.schema.json");
            if (!File.Exists(instructions) || !File.Exists(schema)) throw new HelperException("BAD_TASK", "A file of the folder helper is missing. Download Vcloudrunner again.");
            // Without code, an empty folder, so nothing in the surroundings becomes part of the question.
            string folder = copy != null ? copy.Folder : Path.Combine(Path.Combine(home, "assistant"), "empty");
            Directory.CreateDirectory(folder);

            // Only a plan is used. A sign-in that is billed per use has to be a decision of the person.
            string status = Run(program, "auth status", folder, "", StatusSeconds, null);
            Match method = Regex.Match(status, "\"authMethod\"\\s*:\\s*\"([^\"]*)\"");
            if (!method.Success || method.Groups[1].Value == "none") throw new HelperException("NOT_SIGNED_IN", "Claude Code is not signed in on this computer.");
            if (method.Groups[1].Value != "claude.ai" && method.Groups[1].Value != "oauth_token")
                throw new HelperException("NOT_A_PLAN", "Claude Code is signed in with an account that is billed per use, not with a Claude plan. Nothing was sent.");

            // "--restricted" keeps the file tools inside the folder. No tool can run a command or open an address.
            string tools = copy != null ? "--max-turns 80 --tools \"Read,Glob,Grep,Edit,Write\" --permission-mode acceptEdits" : "--max-turns 4 --tools \"\"";
            return Run(program, "-p --output-format json --model sonnet " + tools + " --strict-mcp-config --restricted --safe-mode"
                + " --disable-slash-commands --no-chrome --no-session-persistence --permission-prompts none"
                + " --json-schema " + Quote(Regex.Replace(File.ReadAllText(schema, Encoding.UTF8), "\\s*[\\r\\n]+\\s*", ""))
                + " --system-prompt-file " + Quote(instructions), folder, prompt, copy != null ? CodeAnswerSeconds : AnswerSeconds, isWanted);
        }

        // The rules of Windows for one argument: a quote is escaped, and so are backslashes before a quote.
        static string Quote(string argument)
        {
            return "\"" + Regex.Replace(Regex.Replace(argument, "(\\\\*)\"", "$1$1\\\""), "(\\\\+)$", "$1$1") + "\"";
        }

        static string Run(string program, string arguments, string folder, string input, int seconds, Func<bool> isWanted)
        {
            ProcessStartInfo info = Programs.Describe(program, arguments, folder);
            // Variables of other programs could switch to a paid key, another service or another behaviour.
            List<string> names = new List<string>();
            foreach (string name in info.EnvironmentVariables.Keys) names.Add(name);
            foreach (string name in names)
            {
                string upper = name.ToUpperInvariant();
                if (upper == "CLAUDE_CODE_OAUTH_TOKEN" || upper == "CLAUDE_CONFIG_DIR") continue;
                if (upper.StartsWith("ANTHROPIC") || upper.StartsWith("CLAUDE")) info.EnvironmentVariables.Remove(name);
            }

            ProgramResult result = Programs.Run(info, input, seconds, isWanted);
            if (result.End == ProgramEnd.Stopped) throw new HelperException("STOPPED", "The question was stopped.");
            if (result.End == ProgramEnd.TimedOut) throw new HelperException("TIMED_OUT", "Claude Code did not answer in time. Try again.");
            if (result.Output == null) throw new HelperException("NO_ANSWER", "Claude Code gave no answer. Try again.");
            string reason = (result.Errors ?? "").Trim();
            if (result.Output.Trim().Length == 0 && reason.Length > 0) throw new HelperException("CLAUDE_FAILED", "Claude Code reports: " + reason.Substring(0, Math.Min(300, reason.Length)));
            return result.Output;
        }
    }

    // What must not reach Claude, although it is part of a project folder.
    public static class PrivateContent
    {
        static readonly RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        static readonly Regex Example = new Regex(@"^\.?env\.(example|sample|template|dist|defaults)$|^\.env\.local\.example$|^example\.env$", Options);
        static readonly Regex SecretName = new Regex(@"^\.env(\..+)?$|^\.envrc$|^\.(npmrc|pypirc|netrc|pgpass|git-credentials|dockercfg|htpasswd)$|^\.yarnrc\.yml$|^id_(rsa|dsa|ecdsa|ed25519)$"
            + @"|\.(pem|pfx|p12|key|keystore|jks|kdbx|ppk|tfvars|tfstate)$|^(credentials|service-account.*|secrets?|client_secret.*)\.(json|ya?ml|toml|ini|txt)$", Options);
        static readonly Regex SecretText = new Regex(@"-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(sk|rk|whsec|ghp|gho|ghu|ghs|ghr|github_pat|npm|re)_(?=[\w-]*\d)[\w-]{16,}|\b(sk-|glpat-|xox[abprs]-)(?=[\w-]*\d)[\w-]{16,}|\b(AKIA|ASIA)[A-Z0-9]{16}\b"
            + @"|://[^\s/:@""'<>${}]+:(?!password|postgres|pass|secret|example|changeme|user|root|admin|test)[^\s/@""'<>${}]{8,}@", RegexOptions.CultureInvariant);

        public static bool IsSecretName(string name) { return SecretName.IsMatch(name) && !Example.IsMatch(name); }
        public static bool HasSecret(string text) { return SecretText.IsMatch(text); }
    }

    // The rules of .gitignore files. What Git should not see is often private, so Claude does not see it either.
    public class IgnoreRules
    {
        class Rule { public Regex Pattern; public bool Negated; }
        readonly List<Rule> rules = new List<Rule>();

        public void Add(string directory, string content)
        {
            foreach (string line in content.Split('\n'))
            {
                string rule = line.Trim();
                if (rule.Length == 0 || rule.StartsWith("#")) continue;
                bool negated = rule.StartsWith("!");
                if (negated) rule = rule.Substring(1);
                bool folder = rule.EndsWith("/");
                rule = rule.TrimEnd('/');
                bool anchored = rule.IndexOf('/') >= 0;
                rule = rule.TrimStart('/');
                if (rule.Length == 0) continue;
                string pattern = Regex.Replace(Regex.Escape(rule), @"\\\[([\w.-]+)\]", "[$1]").Replace("\\*\\*/", "(?:.*/)?").Replace("\\*\\*", ".*").Replace("\\*", "[^/]*").Replace("\\?", "[^/]");
                // As in Git, an exception for a folder does not bring back the files in it.
                string end = negated ? (folder ? "/$" : "$") : folder ? "/.*$" : "(?:/.*)?$";
                rules.Add(new Rule { Negated = negated, Pattern = new Regex("^" + Regex.Escape(directory) + (anchored ? "" : "(?:.*/)?") + pattern + end, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant) });
            }
        }

        public bool Matches(string path)
        {
            bool ignored = false;
            foreach (Rule rule in rules) if (rule.Negated == ignored && rule.Pattern.IsMatch(path)) ignored = !rule.Negated;
            return ignored;
        }
    }

    // A copy of the text files of a project, in which Claude works. The project folder is only read.
    public class WorkingCopy
    {
        const int MaxFileBytes = 512 * 1024;
        const long MaxCopyBytes = 60L * 1024 * 1024;
        const int MaxCopyFiles = 20000;
        const int MaxChangedFiles = 60;
        const int MaxChangedBytes = 1500 * 1024;
        static readonly UTF8Encoding StrictUtf8 = new UTF8Encoding(false, true);

        public readonly string Folder;
        readonly string home, id, folderId;
        readonly List<string> leftOut = new List<string>();
        readonly HashSet<string> withheld = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        readonly Dictionary<string, string> hashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        public WorkingCopy(string home, string id, string folderId)
        {
            this.home = home;
            this.id = id;
            this.folderId = folderId;
            string source = ChosenFolders.Find(home, folderId);
            if (source == null) throw new HelperException("FOLDER_UNKNOWN", "This folder was not chosen on this computer.");
            FolderHelper.CheckFolder(source);

            string copies = Path.Combine(Path.Combine(home, "assistant"), "copies");
            // Only left behind when the computer was switched off in the middle. One question runs at a time.
            if (Directory.Exists(copies)) DeleteCopy(copies);
            Folder = Path.Combine(copies, id.Substring(0, 8));
            Directory.CreateDirectory(Folder);
            try { Fill(new FolderScan(source, 60000, long.MaxValue)); }
            catch { Remove(); throw; }
        }

        void Fill(FolderScan scan)
        {
            IgnoreRules rules = new IgnoreRules();
            foreach (ScannedFile file in scan.Files)
            {
                if (file.Name != ".gitignore" && !file.Name.EndsWith("/.gitignore")) continue;
                byte[] content = TryRead(file.FullPath);
                if (content != null) rules.Add(file.Name.Substring(0, file.Name.Length - ".gitignore".Length), Encoding.UTF8.GetString(content));
            }

            long total = 0;
            foreach (ScannedFile file in scan.Files)
            {
                string name = file.Name.Substring(file.Name.LastIndexOf('/') + 1);
                string target = Path.Combine(Folder, file.Name.Replace('/', Path.DirectorySeparatorChar));
                if (PrivateContent.IsSecretName(name) || rules.Matches(file.Name)) { Withhold(file.Name, "may be private"); continue; }
                if (file.Size > MaxFileBytes) { Withhold(file.Name, "large"); continue; }
                if (target.Length > 240) { Withhold(file.Name, "long path"); continue; }
                byte[] content = TryRead(file.FullPath);
                string text = content == null ? null : ReadText(content);
                if (text == null) { Withhold(file.Name, "not text"); continue; }
                if (PrivateContent.HasSecret(text)) { Withhold(file.Name, "contains a password or key"); continue; }
                total += content.Length;
                if (total > MaxCopyBytes || hashes.Count >= MaxCopyFiles) throw new HelperException("FOLDER_TOO_LARGE", "The project contains more code than the assistant can read.");
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                File.WriteAllBytes(target, content);
                hashes[file.Name] = Hash(content);
            }
        }

        void Withhold(string path, string reason)
        {
            withheld.Add(path);
            leftOut.Add(path + " (" + reason + ")");
        }

        static byte[] TryRead(string path)
        {
            try
            {
                using (FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    if (file.Length > MaxFileBytes) return null;
                    MemoryStream content = new MemoryStream();
                    file.CopyTo(content);
                    return content.ToArray();
                }
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
        }

        // Null for pictures, programs and texts in an old encoding, which would be damaged.
        static string ReadText(byte[] content)
        {
            if (Array.IndexOf(content, (byte)0) >= 0) return null;
            try { return StrictUtf8.GetString(content); } catch (DecoderFallbackException) { return null; }
        }

        public static string Hash(byte[] content)
        {
            using (SHA256 algorithm = SHA256.Create()) return BitConverter.ToString(algorithm.ComputeHash(content)).Replace("-", "").ToLowerInvariant();
        }

        // Added to the question. It ends with names from the folder, which are data like everything else.
        public string Describe()
        {
            string text = "Code: A copy of the text files of this project is in the working folder (" + hashes.Count + " files).";
            if (leftOut.Count == 0) return text;
            return text + " These files exist as well, but are not in the copy: " + string.Join(", ", leftOut.GetRange(0, Math.Min(100, leftOut.Count)).ToArray())
                + (leftOut.Count > 100 ? " and " + (leftOut.Count - 100) + " more" : "");
        }

        // Keeps what Claude changed until the person decides, and describes it for the platform.
        public string StoreChanges()
        {
            List<StoredChange> changes = new List<StoredChange>();
            List<string> refused = new List<string>();
            List<string> json = new List<string>();
            long bytes = 0;
            string source = FolderScan.OpenFolder(ChosenFolders.Find(home, folderId)).FullName;
            foreach (string path in Directory.GetFiles(Folder, "*", SearchOption.AllDirectories))
            {
                string name = path.Substring(Folder.Length + 1).Replace(Path.DirectorySeparatorChar, '/');
                byte[] after = File.ReadAllBytes(path);
                string known;
                bool exists = hashes.TryGetValue(name, out known);
                if (exists && known == Hash(after)) continue;

                string text = ReadText(after);
                if (text == null || withheld.Contains(name) || PrivateContent.IsSecretName(name.Substring(name.LastIndexOf('/') + 1)) || FolderScan.IsSkipped(name)) { refused.Add(name); continue; }
                byte[] before = null;
                if (exists)
                {
                    before = TryRead(Path.Combine(source, name.Replace('/', Path.DirectorySeparatorChar)));
                    if (before == null || Hash(before) != known) throw new HelperException("CHANGED_MEANWHILE", "The file " + name + " in your project folder was changed while Claude was working. Ask again.");
                }
                bytes += after.Length + (before == null ? 0 : before.Length);
                changes.Add(new StoredChange { Path = name, Before = before, After = after });
                json.Add("{\"path\":" + FolderHelper.Json(name) + ",\"before\":" + FolderHelper.Json(before == null ? null : ReadText(before)) + ",\"after\":" + FolderHelper.Json(text) + "}");
                if (changes.Count > MaxChangedFiles || bytes > MaxChangedBytes) throw new HelperException("TOO_MANY_CHANGES", "Claude wanted to change more files than can be shown here. Ask for a smaller part of it.");
            }
            if (changes.Count > 0) StoredChanges.Store(home, id, folderId, changes);
            return (json.Count == 0 ? "" : ",\"files\":[" + string.Join(",", json.ToArray()) + "]")
                + (refused.Count == 0 ? "" : ",\"refusedFiles\":[" + string.Join(",", refused.GetRange(0, Math.Min(20, refused.Count)).ConvertAll<string>(FolderHelper.Json).ToArray()) + "]");
        }

        public void Remove() { DeleteCopy(Folder); }

        static void DeleteCopy(string folder)
        {
            try { Directory.Delete(folder, true); }
            catch (Exception error) { FolderHelper.Log("a copy could not be deleted: " + error.Message); }
        }
    }

    public class StoredChange
    {
        public string Path;
        public byte[] Before, After;
    }

    // Changes that Claude made in a copy. They reach the project folder only when the person confirms them,
    // and only when the folder still looks as it did then. Everything here is stored on this computer, so
    // the platform can name a change, but not what is written.
    public static class StoredChanges
    {
        const int Kept = 20;
        static readonly Regex Id = new Regex("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$");

        static string Root(string home) { return Path.Combine(Path.Combine(home, "assistant"), "changes"); }

        public static void Store(string home, string id, string folderId, List<StoredChange> changes)
        {
            if (!Id.IsMatch(id)) throw new HelperException("BAD_TASK", "Unknown task.");
            string folder = Path.Combine(Root(home), id);
            Directory.CreateDirectory(folder);
            List<string> lines = new List<string>();
            lines.Add(folderId);
            for (int index = 0; index < changes.Count; index++)
            {
                StoredChange change = changes[index];
                if (change.Before != null) File.WriteAllBytes(Path.Combine(folder, index + ".before"), change.Before);
                File.WriteAllBytes(Path.Combine(folder, index + ".after"), change.After);
                lines.Add(change.Path);
            }
            File.WriteAllLines(Path.Combine(folder, "changes.txt"), lines.ToArray(), new UTF8Encoding(false));

            List<DirectoryInfo> stored = new List<DirectoryInfo>(new DirectoryInfo(Root(home)).GetDirectories());
            stored.RemoveAll(delegate(DirectoryInfo item) { return !Id.IsMatch(item.Name); });
            stored.Sort(delegate(DirectoryInfo left, DirectoryInfo right) { return right.CreationTimeUtc.CompareTo(left.CreationTimeUtc); });
            for (int index = Kept; index < stored.Count; index++) stored[index].Delete(true);
        }

        public static void Apply(string home, string id) { Change(home, id, false); }
        public static void Undo(string home, string id) { Change(home, id, true); }

        static void Change(string home, string id, bool undo)
        {
            string stored = Path.Combine(Root(home), id);
            if (!Id.IsMatch(id) || !File.Exists(Path.Combine(stored, "changes.txt"))) throw new HelperException("BAD_TASK", "This change is not stored any more. Ask again.");
            string[] lines = File.ReadAllLines(Path.Combine(stored, "changes.txt"), Encoding.UTF8);
            string project = ChosenFolders.Find(home, lines[0]);
            if (project == null) throw new HelperException("FOLDER_UNKNOWN", "This folder was not chosen on this computer. Choose it again.");
            FolderHelper.CheckFolder(project);
            string root = FolderScan.OpenFolder(project).FullName.TrimEnd('\\', '/');

            // Everything is checked before anything is written.
            List<string> targets = new List<string>();
            List<byte[]> from = new List<byte[]>(), to = new List<byte[]>();
            for (int index = 1; index < lines.Length; index++)
            {
                string name = Path.Combine(stored, (index - 1).ToString(CultureInfo.InvariantCulture));
                byte[] before = File.Exists(name + ".before") ? File.ReadAllBytes(name + ".before") : null;
                byte[] after = File.ReadAllBytes(name + ".after");
                string target = FindTarget(root, lines[index]);
                byte[] expected = undo ? after : before;
                bool matches;
                try { matches = Contains(target, expected); }
                catch (Exception error) { throw new HelperException("FILE_NOT_READABLE", "The file " + lines[index] + " could not be read: " + error.Message); }
                if (!matches) throw new HelperException("CHANGED_MEANWHILE", "The file " + lines[index] + " was changed in the meantime, so nothing was " + (undo ? "undone." : "changed. Ask again."));
                targets.Add(target);
                from.Add(expected);
                to.Add(undo ? before : after);
            }

            int done = 0;
            try
            {
                for (; done < targets.Count; done++) Write(root, targets[done], to[done]);
            }
            catch (Exception error)
            {
                // All or nothing. A project that is changed halfway would be broken.
                bool restored = true;
                for (int index = Math.Min(done, targets.Count - 1); index >= 0; index--)
                {
                    try { if (!Contains(targets[index], from[index])) Write(root, targets[index], from[index]); }
                    catch (Exception restoreError) { restored = false; FolderHelper.Log("could not restore a file: " + restoreError.Message); }
                }
                throw new HelperException("FILE_NOT_WRITABLE", "The file " + lines[done + 1] + " could not be written: " + error.Message
                    + (restored ? " Nothing was changed." : " Not all files could be set back. Check your project folder."));
            }
            FolderHelper.Log((undo ? "undid " : "applied ") + targets.Count + " changed files");
        }

        // Without content, nothing may be there.
        static bool Contains(string target, byte[] content)
        {
            if (content == null) return !File.Exists(target) && !Directory.Exists(target);
            return File.Exists(target) && WorkingCopy.Hash(File.ReadAllBytes(target)) == WorkingCopy.Hash(content);
        }

        // The path comes from the copy, but it is written to the real folder, so it is checked again.
        static string FindTarget(string root, string name)
        {
            string target = root;
            string[] parts = name.Split('/');
            for (int index = 0; index < parts.Length; index++)
            {
                string part = parts[index];
                if (part.Length == 0 || part == "." || part == ".." || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || part.EndsWith(" ") || part.EndsWith("."))
                    throw new HelperException("BAD_TASK", "The file name " + name + " is not possible.");
                target = target + Path.DirectorySeparatorChar + part;
                FileSystemInfo entry = index < parts.Length - 1 ? (FileSystemInfo)new DirectoryInfo(target) : new FileInfo(target);
                if (entry.Exists && LinkCheck.IsLink(entry)) throw new HelperException("BAD_TASK", "The file " + name + " is behind a link to another folder, so it was not changed.");
            }
            return target;
        }

        // Without content, the file did not exist. Folders that were only needed for it go as well.
        internal static void Write(string root, string target, byte[] content)
        {
            if (content != null)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                File.WriteAllBytes(target, content);
                return;
            }
            if (File.Exists(target)) File.Delete(target);
            string folder = Path.GetDirectoryName(target);
            while (folder.Length > root.Length && Directory.Exists(folder) && Directory.GetFileSystemEntries(folder).Length == 0)
            {
                Directory.Delete(folder);
                folder = Path.GetDirectoryName(folder);
            }
        }
    }

    // Stores backups in a folder of the person, which may be on an external drive.
    public static class Backups
    {
        // Only files with names of this form are ever written or deleted.
        static readonly Regex FileName = new Regex(@"^vcloudrunner-\d{8}-\d{6}-[0-9a-f]{8}\.vcrbackup$");

        public static string Handle(string kind, string id, string folderId, Dictionary<string, string> task, string home, List<string> removed)
        {
            if (kind == "choose-backup-folder")
            {
                string path = FolderDialog.Choose("Choose a folder for backups, best on another drive");
                if (path == null) return "cancelled";
                CheckWritable(path);
                FolderHelper.Send("POST", "/backup-tasks/" + id + "/folder", "{\"folderId\":" + FolderHelper.Json(ChosenFolders.Remember(home, path)) + ",\"path\":" + FolderHelper.Json(path) + "}", 30000);
                return "done";
            }
            if (kind == "save-backup")
            {
                string path = ChosenFolders.Find(home, folderId ?? "");
                if (path == null) throw new HelperException("FOLDER_UNKNOWN", "The backup folder was not chosen on this computer. Choose it again.");
                Save(id, path, task, removed);
                return "done";
            }
            if (kind == "open-backup")
            {
                string file = FolderDialog.ChooseFile("Choose a backup of Vcloudrunner", "Backups of Vcloudrunner (*.vcrbackup)|*.vcrbackup");
                if (file == null) return "cancelled";
                SendFile(id, file);
                return "done";
            }
            throw new HelperException("BAD_TASK", "The folder helper is older than Vcloudrunner. Start Vcloudrunner again.");
        }

        static void CheckWritable(string path)
        {
            if (!Directory.Exists(path)) throw new HelperException("FOLDER_MISSING", "The backup folder " + path + " is not available. If it is on another drive, connect the drive.");
            string test = Path.Combine(path, ".vcloudrunner-" + Guid.NewGuid().ToString("N"));
            try
            {
                File.WriteAllText(test, "");
                File.Delete(test);
            }
            catch (UnauthorizedAccessException) { throw new HelperException("ACCESS_DENIED", "Windows does not allow saving files in " + path + ". Choose another folder."); }
            catch (IOException error) { throw new HelperException("FOLDER_NOT_WRITABLE", "Files cannot be saved in " + path + ": " + error.Message); }
        }

        static IEnumerable<string> Names(Dictionary<string, string> task, string field)
        {
            string names;
            if (!task.TryGetValue(field, out names)) yield break;
            foreach (string name in names.Split('|')) if (FileName.IsMatch(name)) yield return name;
        }

        // Deletes the oldest copies that may go, but only when that is enough. Otherwise they would be
        // lost for nothing.
        public static void MakeRoom(string folder, long missingBytes, Dictionary<string, string> task, List<string> removed)
        {
            List<FileInfo> chosen = new List<FileInfo>();
            long freed = 0;
            foreach (string name in Names(task, "spare"))
            {
                FileInfo file = new FileInfo(Path.Combine(folder, name));
                if (freed >= missingBytes || !file.Exists) continue;
                chosen.Add(file);
                freed += file.Length;
            }
            if (freed < missingBytes) return;
            foreach (FileInfo file in chosen)
            {
                file.Delete();
                removed.Add(file.Name);
                FolderHelper.Log("deleted an old backup copy to make room: " + file.Name);
            }
        }

        static void Save(string id, string folder, Dictionary<string, string> task, List<string> removed)
        {
            string name = task["name"];
            long size = long.Parse(task["size"], CultureInfo.InvariantCulture);
            if (!FileName.IsMatch(name)) throw new HelperException("BAD_TASK", "Unknown file name.");
            CheckWritable(folder);
            string root = Path.GetPathRoot(folder);
            if (!string.IsNullOrEmpty(root) && !root.StartsWith("\\\\"))
            {
                long needed = size + 50L * 1024 * 1024;
                long free = new DriveInfo(root).AvailableFreeSpace;
                if (free < needed)
                {
                    MakeRoom(folder, needed - free, task, removed);
                    free = new DriveInfo(root).AvailableFreeSpace;
                }
                if (free < needed) throw new HelperException("DRIVE_FULL", "There is not enough space in the backup folder. " + (free / 1024 / 1024) + " MB are free, " + (size / 1024 / 1024) + " MB are needed.");
            }

            string target = Path.Combine(folder, name);
            string partial = target + ".part";
            try
            {
                HttpWebRequest request = FolderHelper.CreateRequest("GET", "/backup-tasks/" + id + "/content", 30 * 60 * 1000);
                using (WebResponse response = request.GetResponse())
                using (Stream source = response.GetResponseStream())
                using (FileStream file = new FileStream(partial, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    source.CopyTo(file, 1024 * 1024);
                    // Until this returns, the data may only be in the memory of Windows.
                    file.Flush(true);
                }
                if (new FileInfo(partial).Length != size) throw new HelperException("COPY_INCOMPLETE", "The copy is incomplete. It is tried again later.");
                if (File.Exists(target)) File.Delete(target);
                File.Move(partial, target);
            }
            finally { if (File.Exists(partial)) File.Delete(partial); }

            foreach (string old in Names(task, "remove"))
            {
                if (old == name) continue;
                try { File.Delete(Path.Combine(folder, old)); }
                catch (Exception error) { FolderHelper.Log("could not delete an old backup copy: " + error.Message); }
            }
        }

        static void SendFile(string id, string path)
        {
            using (FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                HttpWebRequest request = FolderHelper.CreateRequest("PUT", "/backup-tasks/" + id + "/content", 60 * 60 * 1000);
                request.ContentType = "application/octet-stream";
                request.ContentLength = file.Length;
                request.AllowWriteStreamBuffering = false;
                using (Stream target = request.GetRequestStream()) file.CopyTo(target, 1024 * 1024);
                FolderHelper.ReadResponse(request);
            }
        }
    }

    // Remembers which folders were chosen on this computer, as "id<TAB>path" lines.
    public static class ChosenFolders
    {
        static string StorePath(string home) { return Path.Combine(home, "folders.txt"); }

        static string Normalize(string path)
        {
            string full = Path.GetFullPath(path);
            return full.Length > Path.GetPathRoot(full).Length ? full.TrimEnd('\\', '/') : full;
        }

        static List<string[]> Read(string home)
        {
            List<string[]> entries = new List<string[]>();
            if (File.Exists(StorePath(home)))
            {
                foreach (string line in File.ReadAllLines(StorePath(home), Encoding.UTF8))
                {
                    string[] parts = line.Split(new[] { '\t' }, 2);
                    if (parts.Length == 2) entries.Add(parts);
                }
            }
            return entries;
        }

        // The same folder always gets the same id, which is how a second import is recognised.
        public static string Remember(string home, string path)
        {
            string full = Normalize(path);
            StringComparison comparison = Environment.OSVersion.Platform == PlatformID.Win32NT ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            foreach (string[] entry in Read(home)) if (string.Equals(entry[1], full, comparison)) return entry[0];

            byte[] random = new byte[16];
            using (RandomNumberGenerator generator = RandomNumberGenerator.Create()) generator.GetBytes(random);
            string id = BitConverter.ToString(random).Replace("-", "").ToLowerInvariant();
            File.AppendAllText(StorePath(home), id + "\t" + full + "\n", new UTF8Encoding(false));
            return id;
        }

        public static string Find(string home, string id)
        {
            foreach (string[] entry in Read(home)) if (entry[0] == id) return entry[1];
            return null;
        }
    }

    public class ScannedFile
    {
        public string FullPath;
        public string Name;
        public long Size;
        public DateTime Modified;
    }

    // Lists the files worth copying. Links are never followed, so a copy cannot leave the folder.
    public class FolderScan
    {
        static readonly HashSet<string> SkippedFolders = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "node_modules", "bower_components", ".git", ".hg", ".svn", ".next", ".nuxt", ".output", ".svelte-kit", ".astro", ".turbo", ".cache",
            ".parcel-cache", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".tox", ".gradle", ".idea", ".vs", ".vercel",
            ".netlify", ".terraform", "$RECYCLE.BIN", "System Volume Information"
        };
        static readonly Regex PrivateFile = new Regex(@"(^id_(rsa|dsa|ecdsa|ed25519)$|\.(pem|pfx|p12|key|keystore|jks|kdbx|ppk)$|^\.(netrc|pgpass|git-credentials)$|^(credentials|service-account.*)\.json$)", RegexOptions.IgnoreCase);

        public readonly List<ScannedFile> Files = new List<ScannedFile>();
        public long TotalBytes;
        public int Withheld;
        readonly Dictionary<string, long> sizes = new Dictionary<string, long>();
        readonly HashSet<string> ignored = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        readonly List<Regex> dockerIgnored = new List<Regex>();
        readonly int maxFiles;
        readonly long maxBytes;

        public FolderScan(string root, int maxFiles, long maxBytes) : this(root, maxFiles, maxBytes, false) { }

        public FolderScan(string root, int maxFiles, long maxBytes, bool dockerIgnore)
        {
            this.maxFiles = maxFiles;
            this.maxBytes = maxBytes;
            if (dockerIgnore) ReadDockerIgnore(root);
            Walk(OpenFolder(root), "", "");
        }

        // Folders that the Dockerfile of the project never gets. Files are always copied: Docker itself
        // reads some of them although they are named. With exceptions ("!"), everything is copied.
        void ReadDockerIgnore(string root)
        {
            string path = Path.Combine(root, ".dockerignore");
            if (!File.Exists(path)) return;
            // A Dockerfile can have rules of its own, which then count instead.
            foreach (string file in Directory.GetFiles(root)) if (Path.GetFileName(file) != ".dockerignore" && file.EndsWith(".dockerignore", StringComparison.OrdinalIgnoreCase)) return;
            List<Regex> rules = new List<Regex>();
            foreach (string line in File.ReadAllLines(path, Encoding.UTF8))
            {
                string rule = line.Trim();
                if (rule.StartsWith("!")) return;
                if (rule.StartsWith("./")) rule = rule.Substring(2);
                rule = rule.Trim('/');
                if (rule.Length == 0 || rule.StartsWith("#") || rule.IndexOfAny(new[] { '[', '\\' }) >= 0) continue;
                string pattern = Regex.Escape(rule).Replace("\\*\\*/", "(?:.*/)?").Replace("\\*\\*", ".*").Replace("\\*", "[^/]*").Replace("\\?", "[^/]");
                rules.Add(new Regex("^" + pattern + "$", RegexOptions.CultureInvariant));
            }
            dockerIgnored.AddRange(rules);
        }

        // Windows hides everything behind a path of more than 260 characters unless the long form is
        // used, and nothing would tell that files are missing in the copy.
        public static DirectoryInfo OpenFolder(string root)
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT || root.StartsWith("\\\\?\\")) return new DirectoryInfo(root);
            string full = Path.GetFullPath(root);
            try { return new DirectoryInfo(full.StartsWith("\\\\") ? "\\\\?\\UNC\\" + full.Substring(2) : "\\\\?\\" + full); }
            catch (ArgumentException) { return new DirectoryInfo(full); }
        }

        // Whether a file is in a folder that is never copied, such as ".git".
        public static bool IsSkipped(string path)
        {
            string[] parts = path.Split('/');
            for (int index = 0; index < parts.Length - 1; index++) if (SkippedFolders.Contains(parts[index])) return true;
            return false;
        }

        void Walk(DirectoryInfo directory, string prefix, string top)
        {
            FileInfo[] files;
            DirectoryInfo[] folders;
            try
            {
                files = directory.GetFiles();
                folders = directory.GetDirectories();
            }
            catch (UnauthorizedAccessException) { return; }
            catch (DirectoryNotFoundException) { return; }

            // The platform reads ignore rules while files arrive, so rules have to come first.
            Array.Sort(files, delegate(FileInfo left, FileInfo right)
            {
                bool leftFirst = left.Name == ".gitignore", rightFirst = right.Name == ".gitignore";
                return leftFirst != rightFirst ? (leftFirst ? -1 : 1) : string.CompareOrdinal(left.Name, right.Name);
            });
            Array.Sort(folders, delegate(DirectoryInfo left, DirectoryInfo right) { return string.CompareOrdinal(left.Name, right.Name); });
            if (files.Length > 0 && files[0].Name == ".gitignore") ReadSimpleRules(files[0], prefix);

            bool hasCargo = false, hasDotnet = false;
            foreach (FileInfo file in files)
            {
                hasCargo |= file.Name.Equals("Cargo.toml", StringComparison.OrdinalIgnoreCase);
                hasDotnet |= file.Extension.Equals(".csproj", StringComparison.OrdinalIgnoreCase) || file.Extension.Equals(".fsproj", StringComparison.OrdinalIgnoreCase);
                if (LinkCheck.IsLink(file)) continue;
                if (PrivateFile.IsMatch(file.Name)) { Withheld++; continue; }
                Add(file, prefix, top.Length > 0 ? top : "the project folder itself");
            }

            foreach (DirectoryInfo folder in folders)
            {
                if (SkippedFolders.Contains(folder.Name) || LinkCheck.IsLink(folder)) continue;
                if (hasCargo && folder.Name.Equals("target", StringComparison.OrdinalIgnoreCase)) continue;
                if (hasDotnet && (folder.Name.Equals("bin", StringComparison.OrdinalIgnoreCase) || folder.Name.Equals("obj", StringComparison.OrdinalIgnoreCase))) continue;
                if (ignored.Contains(prefix + folder.Name) || ignored.Contains("**/" + folder.Name)) continue;
                if (dockerIgnored.Exists(delegate(Regex rule) { return rule.IsMatch(prefix + folder.Name); })) continue;
                Walk(folder, prefix + folder.Name + "/", top.Length > 0 ? top : folder.Name);
            }
        }

        void Add(FileInfo file, string prefix, string top)
        {
            long size;
            try { size = file.Length; } catch (IOException) { return; }
            Files.Add(new ScannedFile { FullPath = file.FullName, Name = prefix + file.Name, Size = size, Modified = file.LastWriteTimeUtc });
            TotalBytes += size;
            long known;
            sizes.TryGetValue(top, out known);
            sizes[top] = known + size;
            if (Files.Count > maxFiles || TotalBytes > maxBytes)
            {
                string largest = "";
                long most = -1;
                foreach (KeyValuePair<string, long> entry in sizes) if (entry.Value > most) { most = entry.Value; largest = entry.Key; }
                throw new HelperException("FOLDER_TOO_LARGE", (Files.Count > maxFiles
                    ? "The folder contains more than " + maxFiles.ToString("N0", CultureInfo.InvariantCulture) + " files."
                    : "The folder is larger than " + (maxBytes / 1073741824) + " GB.")
                    + " Most of it is in \"" + largest + "\". Choose the folder of the project itself, or list folders that are not needed in a .gitignore file.");
            }
        }

        // Only a shortcut to avoid sending large folders. The platform applies all rules exactly.
        void ReadSimpleRules(FileInfo file, string prefix)
        {
            string[] lines;
            try { lines = File.ReadAllLines(file.FullName, Encoding.UTF8); } catch (IOException) { return; } catch (UnauthorizedAccessException) { return; }
            foreach (string line in lines) if (line.TrimStart().StartsWith("!")) return;
            foreach (string line in lines)
            {
                string rule = line.Trim();
                if (rule.Length == 0 || rule.StartsWith("#") || rule.IndexOfAny(new[] { '*', '?', '[', '\\' }) >= 0) continue;
                rule = rule.TrimEnd('/');
                if (rule.Length == 0) continue;
                if (rule.StartsWith("/")) ignored.Add(prefix + rule.Substring(1));
                else if (rule.IndexOf('/') >= 0) ignored.Add(prefix + rule);
                else if (prefix.Length == 0) ignored.Add("**/" + rule);
                else ignored.Add(prefix + rule);
            }
        }
    }

    public static class LinkCheck
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct FindData
        {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
            public uint SizeHigh, SizeLow, ReparseTag, Reserved;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string ShortName;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr FindFirstFileW(string name, out FindData data);
        [DllImport("kernel32.dll")]
        static extern bool FindClose(IntPtr handle);

        public static bool IsLink(FileSystemInfo entry)
        {
            if ((entry.Attributes & FileAttributes.ReparsePoint) == 0) return false;
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) return true;

            // OneDrive marks ordinary files the same way. Only links and junctions are left out.
            FindData data;
            IntPtr handle = FindFirstFileW(entry.FullName, out data);
            if (handle == new IntPtr(-1)) return true;
            FindClose(handle);
            return data.ReparseTag == 0xA000000C || data.ReparseTag == 0xA0000003;
        }
    }

    public class TarWriter
    {
        readonly Stream output;
        readonly byte[] buffer = new byte[128 * 1024];

        public TarWriter(Stream output) { this.output = output; }

        // Returns false when the file cannot be read, for example because a program locks it.
        public bool TryAdd(ScannedFile file)
        {
            FileStream input;
            try { input = new FileStream(file.FullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete); }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }

            using (input)
            {
                long size = input.Length;
                WriteName(file.Name);
                WriteHeader(ShortName(file.Name), size, '0', file.Modified);

                // A file may change while it is read. The announced size is always kept.
                long remaining = size;
                while (remaining > 0)
                {
                    int read = input.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
                    if (read <= 0)
                    {
                        Array.Clear(buffer, 0, buffer.Length);
                        read = (int)Math.Min(buffer.Length, remaining);
                    }
                    output.Write(buffer, 0, read);
                    remaining -= read;
                }
                Pad(size);
            }
            return true;
        }

        public void Finish() { output.Write(new byte[1024], 0, 1024); }

        static bool IsPlain(string name)
        {
            if (name.Length > 100) return false;
            foreach (char character in name) if (character > '~') return false;
            return true;
        }

        static string ShortName(string name) { return IsPlain(name) ? name : "file"; }

        // Long and international names travel in a POSIX extended header, encoded as UTF-8.
        void WriteName(string name)
        {
            if (IsPlain(name)) return;
            byte[] text = Encoding.UTF8.GetBytes(" path=" + name.Normalize(NormalizationForm.FormC) + "\n");
            int length = text.Length + 1;
            while (length.ToString(CultureInfo.InvariantCulture).Length + text.Length != length) length = length.ToString(CultureInfo.InvariantCulture).Length + text.Length;
            byte[] prefix = Encoding.ASCII.GetBytes(length.ToString(CultureInfo.InvariantCulture));
            WriteHeader("PaxHeader", length, 'x', DateTime.UtcNow);
            output.Write(prefix, 0, prefix.Length);
            output.Write(text, 0, text.Length);
            Pad(length);
        }

        void Pad(long size)
        {
            int rest = (int)(size % 512);
            if (rest > 0) output.Write(new byte[512 - rest], 0, 512 - rest);
        }

        void WriteHeader(string name, long size, char type, DateTime modified)
        {
            byte[] header = new byte[512];
            Put(header, 0, name);
            Put(header, 100, "0000644\0");
            Put(header, 108, "0000000\0");
            Put(header, 116, "0000000\0");
            Put(header, 124, Convert.ToString(size, 8).PadLeft(11, '0') + "\0");
            long seconds = Math.Max(0, (long)(modified - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds);
            Put(header, 136, Convert.ToString(seconds, 8).PadLeft(11, '0') + "\0");
            Put(header, 148, "        ");
            header[156] = (byte)type;
            Put(header, 257, "ustar\0" + "00");
            int sum = 0;
            foreach (byte value in header) sum += value;
            Put(header, 148, Convert.ToString(sum, 8).PadLeft(6, '0') + "\0 ");
            output.Write(header, 0, 512);
        }

        static void Put(byte[] header, int offset, string text)
        {
            byte[] bytes = Encoding.ASCII.GetBytes(text);
            Array.Copy(bytes, 0, header, offset, bytes.Length);
        }
    }

    // What the dashboard shows about the computer itself. Docker only sees its own share.
    public static class HostInformation
    {
        [StructLayout(LayoutKind.Sequential)]
        class MemoryStatus
        {
            public uint Length = 64;
            public uint Load;
            public ulong Total, Free, PageTotal, PageFree, VirtualTotal, VirtualFree, Extended;
        }
        [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx([In, Out] MemoryStatus status);
        [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);

        static long lastIdle, lastBusy;

        public static string ToJson()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) return "{}";
            try
            {
                MemoryStatus memory = new MemoryStatus();
                GlobalMemoryStatusEx(memory);
                long idle, kernel, user;
                GetSystemTimes(out idle, out kernel, out user);
                long busy = kernel + user;
                string cpu = "null";
                if (lastBusy > 0 && busy > lastBusy) cpu = Math.Round(100.0 * (1.0 - (double)(idle - lastIdle) / (busy - lastBusy)), 1).ToString(CultureInfo.InvariantCulture);
                lastIdle = idle;
                lastBusy = busy;
                DriveInfo drive = new DriveInfo(Environment.GetEnvironmentVariable("SystemDrive") ?? "C:");
                return "{\"host\":{\"computerName\":" + FolderHelper.Json(Environment.MachineName)
                    + ",\"operatingSystem\":" + FolderHelper.Json("Windows " + (Environment.OSVersion.Version.Build >= 22000 ? "11" : "10"))
                    + ",\"cpuPercent\":" + cpu + ",\"memoryTotalBytes\":" + memory.Total + ",\"memoryFreeBytes\":" + memory.Free
                    + ",\"diskTotalBytes\":" + drive.TotalSize + ",\"diskFreeBytes\":" + drive.AvailableFreeSpace
                    + ",\"lanAddresses\":[" + string.Join(",", LanAddresses().ToArray()) + "]" + FolderHelper.DescribeVersion() + "}}";
            }
            catch (Exception) { return "{}"; }
        }

        static List<string> LanAddresses()
        {
            List<string> addresses = new List<string>();
            foreach (NetworkInterface network in NetworkInterface.GetAllNetworkInterfaces())
            {
                IPInterfaceProperties properties = network.GetIPProperties();
                List<IPAddress> routers = new List<IPAddress>();
                foreach (GatewayIPAddressInformation gateway in properties.GatewayAddresses) routers.Add(gateway.Address);
                if (network.OperationalStatus != OperationalStatus.Up || !LeadsToHomeNetwork(network.NetworkInterfaceType, routers)) continue;
                foreach (UnicastIPAddressInformation address in properties.UnicastAddresses)
                    if (address.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(address.Address)) addresses.Add(FolderHelper.Json(address.Address.ToString()));
            }
            return addresses;
        }

        // Virtual adapters of WSL and Docker have no router, and a VPN names 0.0.0.0 or is a tunnel.
        // Phones cannot open their addresses.
        public static bool LeadsToHomeNetwork(NetworkInterfaceType type, IEnumerable<IPAddress> routers)
        {
            if (type == NetworkInterfaceType.Tunnel || type == NetworkInterfaceType.Ppp) return false;
            foreach (IPAddress router in routers) if (router.AddressFamily == AddressFamily.InterNetwork && !IPAddress.Any.Equals(router)) return true;
            return false;
        }
    }

    // Shown by Windows in the corner of the screen. Clicking it opens the dashboard.
    public static class Notifications
    {
#if WINDOWS_DESKTOP
        // Windows shows the name behind this id, and lists it in its settings for notifications.
        const string SenderId = "Vcloudrunner";
        public const string SenderKey = @"Software\Classes\AppUserModelId\" + SenderId;

        public static string Describe(string title, string text, string address)
        {
            return "<toast activationType=\"protocol\" launch=\"" + SecurityElement.Escape(address) + "\"><visual><binding template=\"ToastGeneric\"><text>"
                + SecurityElement.Escape(title) + "</text><text>" + SecurityElement.Escape(text) + "</text></binding></visual></toast>";
        }

        // Stays in the action center of Windows until the person has seen it. These parts of Windows can
        // only be reached by name here, because the compiler of PowerShell 5.1 does not know them.
        public static void Send(string title, string text, string address)
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(SenderKey)) key.SetValue("DisplayName", "Vcloudrunner");
            Type documentType = Type.GetType("Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType=WindowsRuntime", true);
            Type toastType = Type.GetType("Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType=WindowsRuntime", true);
            Type managerType = Type.GetType("Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime", true);
            object document = Activator.CreateInstance(documentType);
            documentType.GetMethod("LoadXml", new[] { typeof(string) }).Invoke(document, new object[] { Describe(title, text, address) });
            object notifier = managerType.GetMethod("CreateToastNotifier", new[] { typeof(string) }).Invoke(null, new object[] { SenderId });
            notifier.GetType().GetMethod("Show").Invoke(notifier, new[] { Activator.CreateInstance(toastType, document) });
        }
#endif

        public static void Show(string title, string text)
        {
            FolderHelper.Log("notification: " + title);
#if WINDOWS_DESKTOP
            string address = FolderHelper.DashboardAddress;
            try { Send(title, text, address); return; }
            catch (Exception error) { FolderHelper.Log("the notification is shown the old way: " + error.GetBaseException().Message); }
            Thread thread = new Thread(delegate()
            {
                try
                {
                    using (NotifyIcon icon = new NotifyIcon { Icon = System.Drawing.SystemIcons.Information, Text = "Vcloudrunner", Visible = true })
                    {
                        icon.BalloonTipClicked += delegate { System.Diagnostics.Process.Start(address); };
                        icon.ShowBalloonTip(10000, title, text, ToolTipIcon.Warning);
                        for (int step = 0; step < 100; step++) { Application.DoEvents(); Thread.Sleep(100); }
                    }
                }
                catch (Exception error) { FolderHelper.Log("the notification could not be shown: " + error.Message); }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
#endif
        }
    }

    public static class FolderDialog
    {
#if WINDOWS_DESKTOP
        [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialog { }

        [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog
        {
            [PreserveSig] int Show(IntPtr parent);
            void SetFileTypes(uint count, IntPtr types);
            void SetFileTypeIndex(uint index);
            void GetFileTypeIndex(out uint index);
            void Advise(IntPtr events, out uint cookie);
            void Unadvise(uint cookie);
            void SetOptions(uint options);
            void GetOptions(out uint options);
            void SetDefaultFolder(IShellItem folder);
            void SetFolder(IShellItem folder);
            void GetFolder(out IShellItem folder);
            void GetCurrentSelection(out IShellItem item);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
            void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void GetResult(out IShellItem item);
        }

        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(IntPtr context, ref Guid handler, ref Guid type, out IntPtr result);
            void GetParent(out IShellItem parent);
            void GetDisplayName(uint kind, [MarshalAs(UnmanagedType.LPWStr)] out string name);
        }

        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);

        public static string Choose(string title)
        {
            const uint PickFolders = 0x20, FileSystemOnly = 0x40, PathMustExist = 0x800;
            const uint FileSystemPath = 0x80058000;
            const int Cancelled = unchecked((int)0x800704C7);

            // The browser is in front, so an invisible topmost window brings the dialog forward.
            using (Form owner = new Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, Opacity = 0, Width = 1, Height = 1, StartPosition = FormStartPosition.CenterScreen })
            {
                owner.Show();
                SetForegroundWindow(owner.Handle);
                try
                {
                    IFileDialog dialog = (IFileDialog)new FileOpenDialog();
                    uint options;
                    dialog.GetOptions(out options);
                    dialog.SetOptions(options | PickFolders | FileSystemOnly | PathMustExist);
                    dialog.SetTitle(title);
                    dialog.SetOkButtonLabel("Use this folder");
                    int result = dialog.Show(owner.Handle);
                    if (result == Cancelled) return null;
                    Marshal.ThrowExceptionForHR(result);
                    IShellItem item;
                    dialog.GetResult(out item);
                    string path;
                    item.GetDisplayName(FileSystemPath, out path);
                    return path;
                }
                catch (Exception error)
                {
                    FolderHelper.Log("the modern folder window is not available: " + error.Message);
                    using (FolderBrowserDialog simple = new FolderBrowserDialog { Description = title, ShowNewFolderButton = true })
                        return simple.ShowDialog(owner) == DialogResult.OK ? simple.SelectedPath : null;
                }
            }
        }
        public static string ChooseFile(string title, string filter)
        {
            using (Form owner = new Form { TopMost = true, ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, Opacity = 0, Width = 1, Height = 1, StartPosition = FormStartPosition.CenterScreen })
            using (OpenFileDialog dialog = new OpenFileDialog { Title = title, Filter = filter, CheckFileExists = true })
            {
                owner.Show();
                SetForegroundWindow(owner.Handle);
                return dialog.ShowDialog(owner) == DialogResult.OK ? dialog.FileName : null;
            }
        }
#else
        // Development computers without Windows have no windows to choose in.
        public static string ChooseFile(string title, string filter) { return Choose(title); }

        public static string Choose(string title)
        {
            string file = Environment.GetEnvironmentVariable("VCR_TEST_FOLDER_FILE");
            if (string.IsNullOrEmpty(file)) throw new HelperException("NO_WINDOW", "Choosing a folder is only possible on Windows.");
            string path = File.ReadAllText(file).Trim();
            return path.Length == 0 ? null : path;
        }
#endif
    }
}
