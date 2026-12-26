'use client';

import { useId, useState, useTransition } from 'react';
import { Check, CircleAlert, Loader2, Minus } from 'lucide-react';
import { toast } from 'sonner';

import { dismissAssistantAction, runAssistantAction, undoAssistantAction } from '@/app/hosting-actions';
import type { ActionResult } from '@/lib/action-result';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { AssistantAction, AssistantConversation, DiffLine } from '@/lib/assistant';
import { cn } from '@/lib/utils';

const LINE_STYLES: Record<DiffLine['type'], { sign: string; meaning: string; className: string }> = {
  same: { sign: ' ', meaning: '', className: 'text-muted-foreground' },
  added: { sign: '+', meaning: 'Added: ', className: 'bg-success/10 text-success' },
  removed: { sign: '-', meaning: 'Removed: ', className: 'bg-danger/10 text-danger' },
  gap: { sign: ' ', meaning: '', className: 'text-muted-foreground' }
};

function ChangedFiles({ files }: { files: NonNullable<AssistantAction['files']> }) {
  return (
    <div className="space-y-2">
      {files.map((file) => (
        // Open from the start: what is confirmed has to be seen.
        <details key={file.path} open className="rounded-md bg-background">
          <summary className="cursor-pointer break-all rounded-md px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{file.path}{file.isNew ? ' (new file)' : ''}</summary>
          <div tabIndex={0} role="region" aria-label={`Changes in ${file.path}`} className="max-h-96 overflow-auto border-t pb-2 font-mono text-xs leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <div className="w-max min-w-full">
              {file.lines.map((line, index) => {
                const style = LINE_STYLES[line.type];
                return line.type === 'gap'
                  ? <div key={index} className="select-none px-3 text-muted-foreground" aria-label="Unchanged lines">⋯</div>
                  : <div key={index} className={cn('whitespace-pre px-3', style.className)}><span aria-hidden="true" className="mr-2 select-none">{style.sign}</span><span className="sr-only">{style.meaning}</span>{line.text}</div>;
              })}
            </div>
          </div>
        </details>
      ))}
    </div>
  );
}

const OUTCOMES = {
  done: { icon: Check, className: 'text-success' },
  failed: { icon: CircleAlert, className: 'text-danger' },
  dismissed: { icon: Minus, className: 'text-muted-foreground' }
} as const;

interface AssistantActionCardProps {
  action: AssistantAction;
  /** While another step or an answer is on its way. */
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onChange: (conversation: AssistantConversation) => void;
}

/** One step the assistant suggests. Only the button on this card makes it happen. */
export function AssistantActionCard({ action, disabled, onBusy, onChange }: AssistantActionCardProps) {
  const id = useId();
  const [value, setValue] = useState('');
  const [typed, setTyped] = useState('');
  const [pending, startTransition] = useTransition();
  const open = action.status === 'suggested' || action.status === 'failed';
  const running = pending || action.status === 'running';
  const outcome = !running && action.status !== 'suggested' && action.status !== 'running' ? OUTCOMES[action.status] : null;
  const ready = (!action.input || value !== '') && (!action.confirmation || typed === action.confirmation);

  const perform = (work: () => Promise<ActionResult<AssistantConversation>>) => {
    onBusy(true);
    startTransition(async () => {
      const result = await work();
      onBusy(false);
      if (result.ok) {
        setValue('');
        setTyped('');
        onChange(result.data);
      } else {
        toast.error(result.message);
      }
    });
  };

  return (
    <form
      aria-labelledby={`${id}-title`}
      className={cn('space-y-3 rounded-lg border px-4 py-3', action.confirmation && open ? 'border-danger/40' : null, action.status === 'dismissed' ? 'opacity-70' : null)}
      onSubmit={(event) => {
        event.preventDefault();
        if (open && ready && !disabled && !running) perform(() => runAssistantAction(action.id, action.input ? value : undefined));
      }}
    >
      <div className="space-y-1">
        <p id={`${id}-title`} className="break-words font-medium">{action.title}</p>
        {action.reason ? <p className="break-words text-sm text-muted-foreground">Why, says Claude: {action.reason}</p> : null}
        {action.details.length > 0 ? <ul className="list-disc space-y-0.5 pl-5 text-sm">{action.details.map((detail) => <li key={detail} className="break-words">{detail}</li>)}</ul> : null}
      </div>

      {action.files ? <ChangedFiles files={action.files} /> : null}
      {open && action.warning ? <p className={cn('text-sm', action.confirmation ? 'text-danger' : 'text-warning')}>{action.warning}</p> : null}

      {open && action.input ? (
        <div>
          <label htmlFor={`${id}-value`} className="field-label">{action.input.label}</label>
          <Input id={`${id}-value`} type="password" autoComplete="off" value={value} className="max-w-sm" onChange={(event) => setValue(event.target.value)} />
        </div>
      ) : null}
      {open && action.confirmation ? (
        <div>
          <label htmlFor={`${id}-confirm`} className="field-label">Type <strong>{action.confirmation}</strong> to confirm</label>
          <Input id={`${id}-confirm`} autoComplete="off" value={typed} className="max-w-sm" onChange={(event) => setTyped(event.target.value)} />
        </div>
      ) : null}

      <div aria-live="polite" className="text-sm empty:hidden">
        {running ? <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Working on it</p> : null}
        {outcome ? <p className="flex items-start gap-2"><outcome.icon className={cn('mt-0.5 h-4 w-4 shrink-0', outcome.className)} aria-hidden="true" /><span className="min-w-0 break-words">{action.result ?? (action.status === 'dismissed' ? 'Not done' : 'Done')}</span></p> : null}
        {action.status === 'suggested' && action.result ? <p className="text-muted-foreground">{action.result}</p> : null}
      </div>

      {open && !running ? (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" variant={action.confirmation ? 'destructive' : 'default'} disabled={disabled || !ready}>{action.status === 'failed' ? 'Try again' : action.confirmation ? 'Delete for good' : 'Do this'}</Button>
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => perform(() => dismissAssistantAction(action.id))}>No, thanks</Button>
        </div>
      ) : null}
      {action.canUndo && !running ? <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => perform(() => undoAssistantAction(action.id))}>Undo</Button> : null}
    </form>
  );
}
