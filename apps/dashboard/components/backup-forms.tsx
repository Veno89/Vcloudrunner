'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { FileUp, FolderOpen, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { chooseBackupFolder, createBackup, deleteBackup, forgetBackupFolder, importBackup, restoreProject, saveBackupSettings, setRecoveryPassword, unlockBackup } from '@/app/backups/actions';
import { ActionButton } from '@/components/action-button';
import { TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';
import type { BackupSettings } from '@/lib/backups';

interface ProjectChoice {
  id: string;
  name: string;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SELECT = 'h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function ProjectSelection({ projects, selected, onChange }: { projects: ProjectChoice[]; selected: string[] | null; onChange: (value: string[] | null) => void }) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="field-label">Projects</legend>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[hsl(var(--primary))]" checked={selected === null} onChange={(event) => onChange(event.target.checked ? null : projects.map((project) => project.id))} />All projects, also ones added later</label>
      {selected !== null ? (
        <div className="flex flex-wrap gap-x-5 gap-y-1.5 pl-6">
          {projects.map((project) => (
            <label key={project.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4 accent-[hsl(var(--primary))]" checked={selected.includes(project.id)} onChange={(event) => onChange(event.target.checked ? [...selected, project.id] : selected.filter((id) => id !== project.id))} />{project.name}
            </label>
          ))}
        </div>
      ) : null}
    </fieldset>
  );
}

export function BackUpNow({ projects, busy }: { projects: ProjectChoice[]; busy: boolean }) {
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<string[] | null>(null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton action={() => createBackup(selected)} disabled={busy || projects.length === 0 || selected?.length === 0}>{busy ? 'A backup is being made' : 'Back up now'}</ActionButton>
        {projects.length > 1 ? <Button type="button" variant="ghost" onClick={() => { setChoosing(!choosing); setSelected(null); }}>{choosing ? 'Back up everything' : 'Choose projects'}</Button> : null}
      </div>
      {choosing ? <ProjectSelection projects={projects} selected={selected} onChange={setSelected} /> : null}
    </div>
  );
}

export function AutomaticBackups({ settings, projects }: { settings: BackupSettings; projects: ProjectChoice[] }) {
  const [value, setValue] = useState(settings);
  const [pending, startTransition] = useTransition();
  const [timeZone, setTimeZone] = useState(settings.timeZone);
  useEffect(() => setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  const change = (next: Partial<BackupSettings>) => setValue((current) => ({ ...current, ...next }));

  return (
    <form
      className="space-y-4 rounded-lg border bg-card px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const { automatic, frequency, weekday, time, keep, projectIds } = value;
          const result = await saveBackupSettings({ automatic, frequency, weekday, time, keep, projectIds, timeZone });
          if (result.ok) toast.success(automatic ? 'Automatic backups are on' : 'Automatic backups are off');
          else toast.error(result.message);
        });
      }}
    >
      <label className="flex items-start gap-3">
        <input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={value.automatic} onChange={(event) => change({ automatic: event.target.checked })} />
        <span><span className="block font-medium">Make backups automatically</span><span className="block text-sm text-muted-foreground">If the computer is off at that time, the backup is made as soon as it is on again.</span></span>
      </label>
      {value.automatic ? (
        <div className="space-y-4 pl-7">
          <div className="flex flex-wrap items-end gap-3">
            <label><span className="field-label">How often</span><select className={SELECT} value={value.frequency} onChange={(event) => change({ frequency: event.target.value as BackupSettings['frequency'] })}><option value="daily">Every day</option><option value="weekly">Every week</option></select></label>
            {value.frequency === 'weekly' ? <label><span className="field-label">Day</span><select className={SELECT} value={value.weekday} onChange={(event) => change({ weekday: Number(event.target.value) })}>{WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}</select></label> : null}
            <label><span className="field-label">Time</span><input type="time" required className={SELECT} value={value.time} onChange={(event) => change({ time: event.target.value })} /></label>
            <label><span className="field-label">Keep the newest</span><select className={SELECT} value={value.keep} onChange={(event) => change({ keep: Number(event.target.value) })}>{[3, 7, 14, 30, 60, 90].concat([3, 7, 14, 30, 60, 90].includes(value.keep) ? [] : [value.keep]).sort((a, b) => a - b).map((count) => <option key={count} value={count}>{count} backups</option>)}</select></label>
          </div>
          <p className="text-sm text-muted-foreground">Older automatic backups are deleted, here and in the backup folder. Backups you make yourself stay until you delete them.</p>
          <ProjectSelection projects={projects} selected={value.projectIds} onChange={(projectIds) => change({ projectIds })} />
        </div>
      ) : null}
      <Button type="submit" variant="outline" size="sm" disabled={pending || (value.automatic && value.projectIds?.length === 0)}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save</Button>
    </form>
  );
}

export function BackupFolder({ path, choosing, connected }: { path: string | null; choosing: boolean; connected: boolean }) {
  if (choosing) {
    return <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin text-primary" />Choose the folder in the window that opened on this computer.</p>;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {path ? <p className="mr-2 break-all font-mono text-[0.8125rem]">{path}</p> : null}
      <ActionButton action={chooseBackupFolder} variant="outline" size="sm" disabled={!connected}><FolderOpen className="h-4 w-4" />{path ? 'Change folder' : 'Choose folder'}</ActionButton>
      {path ? <ActionButton action={forgetBackupFolder} variant="ghost" size="sm" success="New backups are no longer copied. Existing copies were kept.">Stop copying</ActionButton> : null}
    </div>
  );
}

export function RecoveryPassword({ exists }: { exists: boolean }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [pending, startTransition] = useTransition();
  if (!open) {
    return <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>{exists ? 'Change password' : 'Set password'}</Button>;
  }
  return (
    <form
      className="max-w-sm space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (password !== repeated) {
          toast.error('The two passwords are different');
          return;
        }
        startTransition(async () => {
          const result = await setRecoveryPassword(password);
          if (result.ok) {
            toast.success('New backups can be opened with this password');
            setOpen(false);
            setPassword('');
            setRepeated('');
          } else {
            toast.error(result.message);
          }
        });
      }}
    >
      <TextField label="Recovery password" type="password" value={password} onChange={setPassword} required hint="At least 12 characters. Write it down and keep it away from this computer. Nobody can restore it for you." />
      <TextField label="Repeat it" type="password" value={repeated} onChange={setRepeated} required />
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save password</Button><Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button></div>
    </form>
  );
}

export function ImportBackup({ connected }: { connected: boolean }) {
  return <ActionButton action={importBackup} variant="outline" size="sm" disabled={!connected}><FileUp className="h-4 w-4" />Open backup file</ActionButton>;
}

export function UnlockBackup({ id }: { id: string }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <form
      className="max-w-sm space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await unlockBackup(id, password);
          if (!result.ok) setError(result.message);
        });
      }}
    >
      <TextField label="Recovery password" type="password" value={password} onChange={setPassword} required hint="The one that was set on the computer where the backup was made." />
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <Button type="submit" size="sm" disabled={pending || password === ''}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Open backup</Button>
    </form>
  );
}

export function RestoreProject({ backupId, project, taken }: { backupId: string; project: ProjectChoice; taken: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(taken ? `${project.name} (restored)` : project.name);
  const [pending, startTransition] = useTransition();
  if (!open) {
    return <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>Restore</Button>;
  }
  return (
    <form
      className="w-full space-y-3 border-t pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await restoreProject(backupId, project.id, name.trim());
          if (result.ok) {
            toast.success(`${name.trim()} is being restored`);
            router.push('/backups');
          } else {
            toast.error(result.message);
          }
        });
      }}
    >
      <div className="max-w-sm"><TextField label="Name of the restored project" value={name} onChange={setName} required /></div>
      <p className="text-sm text-muted-foreground">{taken ? `A separate copy is created next to ${project.name}. It has its own address, database and files, so you can look at it calmly. ${project.name} is not changed. When the copy is right, delete the one you do not need.` : 'The project is created with its settings, database and files, and then started.'}</p>
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={pending || name.trim() === ''}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{taken ? 'Create restored copy' : 'Restore project'}</Button><Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Cancel</Button></div>
    </form>
  );
}

export function DeleteBackup({ id, copied }: { id: string; copied: boolean }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)}>Delete backup</Button>;
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-sm">{copied ? 'Delete it here? The copy in the backup folder stays.' : 'Delete this backup forever?'}</span>
      <ActionButton action={() => deleteBackup(id)} variant="destructive" size="sm" success="The backup was deleted" onSuccess={() => router.push('/backups')}>Delete backup</ActionButton>
      <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>Keep</Button>
    </span>
  );
}
