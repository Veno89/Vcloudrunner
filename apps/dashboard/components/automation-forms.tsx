'use client';

import { useEffect, useState, useTransition } from 'react';
import { CircleAlert, CircleCheck, CircleDashed, Loader2, Plus } from 'lucide-react';
import { toast } from 'sonner';

import { removeSchedule, runSchedule, saveSchedule, setAutoDeploy } from '@/app/hosting-actions';
import { ActionButton } from '@/components/action-button';
import { TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';
import { formatAgo } from '@/lib/format';
import { INTERVALS, WEEKDAYS, describeSchedule, type ScheduledRequest, type ScheduledRequestInput } from '@/lib/schedules';

const SELECT = 'h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function AutoDeployForm({ projectId, enabled, branch, checkedAt, error }: { projectId: string; enabled: boolean; branch: string; checkedAt: string | null; error: string | null }) {
  const [pending, startTransition] = useTransition();
  return (
    <div className="space-y-2">
      <label className="flex items-start gap-3">
        <input
          type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={enabled} disabled={pending}
          onChange={(event) => {
            const next = event.target.checked;
            startTransition(async () => {
              const result = await setAutoDeploy(projectId, next);
              if (result.ok) toast.success(next ? 'New commits are deployed by themselves from now on' : 'New commits are no longer deployed by themselves');
              else toast.error(result.message);
            });
          }}
        />
        <span><span className="flex items-center gap-2 font-medium">Deploy new commits by itself{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}</span><span className="block text-sm text-muted-foreground">This computer looks for changes in the branch {branch} every two minutes. If a new version does not start, the current one keeps running.</span></span>
      </label>
      {enabled ? <p className={`pl-7 text-sm ${error ? 'text-danger' : 'text-muted-foreground'}`}>{error ?? `Last checked ${formatAgo(checkedAt)}`}</p> : null}
    </div>
  );
}

const EMPTY: ScheduledRequestInput = { name: '', path: '/api/', method: 'GET', secretSetting: null, intervalMinutes: 60, frequency: null, weekday: 1, time: '03:00', timeZone: 'UTC', enabled: true };

export function Schedules({ projectId, schedules, settingNames }: { projectId: string; schedules: ScheduledRequest[]; settingNames: string[] }) {
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      {schedules.length > 0 ? (
        <ul className="divide-y rounded-lg border bg-card">
          {schedules.map((schedule) => (
            <li key={schedule.id} className="px-4 py-3">
              {editing === schedule.id
                ? <ScheduleForm projectId={projectId} id={schedule.id} initial={schedule} settingNames={settingNames} onClose={() => setEditing(null)} />
                : <ScheduleRow projectId={projectId} schedule={schedule} onEdit={() => setEditing(schedule.id)} />}
            </li>
          ))}
        </ul>
      ) : null}
      {editing === 'new'
        ? <div className="rounded-lg border bg-card px-4 py-4"><ScheduleForm projectId={projectId} id={null} initial={EMPTY} settingNames={settingNames} onClose={() => setEditing(null)} /></div>
        : <Button type="button" variant="outline" size="sm" onClick={() => setEditing('new')}><Plus className="h-4 w-4" />Add scheduled task</Button>}
    </div>
  );
}

function ScheduleRow({ projectId, schedule, onEdit }: { projectId: string; schedule: ScheduledRequest; onEdit: () => void }) {
  const Icon = !schedule.enabled || !schedule.lastRunAt ? CircleDashed : schedule.lastError ? CircleAlert : CircleCheck;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Icon className={`h-4 w-4 shrink-0 ${!schedule.enabled || !schedule.lastRunAt ? 'text-muted-foreground' : schedule.lastError ? 'text-danger' : 'text-success'}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{schedule.name}</p>
        <p className="break-all text-sm text-muted-foreground">{schedule.enabled ? `${describeSchedule(schedule)}${schedule.time && !schedule.intervalMinutes && schedule.timeZone === 'UTC' ? ' UTC' : ''}` : 'Switched off'}, <span className="font-mono text-[0.8125rem]">{schedule.path}</span></p>
        <p className={`text-sm ${schedule.lastError ? 'text-danger' : 'text-muted-foreground'}`}>{schedule.lastRunAt ? `${schedule.lastError ?? 'Worked'}, ${formatAgo(schedule.lastRunAt)}` : 'Has not run yet'}</p>
      </div>
      <div className="flex gap-1">
        <ActionButton action={() => runSchedule(projectId, schedule.id)} variant="outline" size="sm">Run now</ActionButton>
        <Button type="button" variant="ghost" size="sm" onClick={onEdit}>Edit</Button>
      </div>
    </div>
  );
}

function ScheduleForm({ projectId, id, initial, settingNames, onClose }: { projectId: string; id: string | null; initial: ScheduledRequestInput; settingNames: string[]; onClose: () => void }) {
  const [value, setValue] = useState<ScheduledRequestInput>(() => ({ ...initial, time: initial.time ?? '03:00' }));
  const [timeZone, setTimeZone] = useState(initial.timeZone);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useEffect(() => setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  const change = (next: Partial<ScheduledRequestInput>) => setValue((current) => ({ ...current, ...next }));
  const when = value.intervalMinutes ? String(value.intervalMinutes) : value.frequency ?? 'daily';

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const { name, path, method, secretSetting, intervalMinutes, frequency, weekday, time, enabled } = value;
          const result = await saveSchedule(projectId, id, { name, path, method, secretSetting, intervalMinutes, frequency, weekday, time: intervalMinutes ? null : time, timeZone, enabled });
          if (result.ok) onClose();
          else setError(result.message);
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Name" value={value.name} onChange={(name) => change({ name })} placeholder="Send reminders" required />
        <TextField label="Address in the application" mono value={value.path} onChange={(path) => change({ path })} placeholder="/api/cron/reminders" required />
        <label><span className="field-label">When</span>
          <select className={SELECT} value={when} onChange={(event) => (/^\d+$/.test(event.target.value) ? change({ intervalMinutes: Number(event.target.value), frequency: null }) : change({ intervalMinutes: null, frequency: event.target.value as 'daily' | 'weekly' }))}>
            {INTERVALS.map(([minutes, label]) => <option key={minutes} value={minutes}>{label}</option>)}
            {value.intervalMinutes && !INTERVALS.some(([minutes]) => minutes === value.intervalMinutes) ? <option value={value.intervalMinutes}>{describeSchedule(value)}</option> : null}
            <option value="daily">Every day</option><option value="weekly">Every week</option>
          </select>
        </label>
        {!value.intervalMinutes ? (
          <div className="flex gap-3">
            {value.frequency === 'weekly' ? <label className="flex-1"><span className="field-label">Day</span><select className={SELECT} value={value.weekday} onChange={(event) => change({ weekday: Number(event.target.value) })}>{WEEKDAYS.map((day, index) => <option key={day} value={index}>{day}</option>)}</select></label> : null}
            <label className="flex-1"><span className="field-label">Time</span><input type="time" required className={SELECT} value={value.time ?? ''} onChange={(event) => change({ time: event.target.value })} /></label>
          </div>
        ) : null}
        <label><span className="field-label">Send a secret with it</span>
          <select className={SELECT} value={value.secretSetting ?? ''} onChange={(event) => change({ secretSetting: event.target.value || null })}>
            <option value="">No</option>
            {settingNames.map((name) => <option key={name} value={name}>{name}</option>)}
            {value.secretSetting && !settingNames.includes(value.secretSetting) ? <option value={value.secretSetting}>{value.secretSetting} (missing)</option> : null}
          </select>
          <span className="field-hint">Many applications only accept these requests with a secret such as CRON_SECRET. It is sent as &quot;Authorization: Bearer&quot;.</span>
        </label>
        <label><span className="field-label">Method</span><select className={SELECT} value={value.method} onChange={(event) => change({ method: event.target.value as 'GET' | 'POST' })}><option>GET</option><option>POST</option></select></label>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[hsl(var(--primary))]" checked={value.enabled} onChange={(event) => change({ enabled: event.target.checked })} />Switched on</label>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save</Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        {id ? <ActionButton action={() => removeSchedule(projectId, id)} variant="ghost" size="sm" className="ml-auto text-danger" success="The scheduled task was deleted" onSuccess={onClose}>Delete</ActionButton> : null}
      </div>
    </form>
  );
}
