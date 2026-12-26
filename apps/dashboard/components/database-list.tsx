'use client';

import { useState, useTransition } from 'react';
import { CheckCircle2, Download, Eye, KeyRound, Loader2, Plus, Trash2, TriangleAlert, Upload, XCircle } from 'lucide-react';
import { toast } from 'sonner';

import { createDatabaseAction, deleteDatabaseAction, linkDatabaseAction, revealDatabaseAction, rotateDatabaseAction, setDatabaseVerifyTls } from '@/app/hosting-actions';
import type { ActionResult } from '@/lib/action-result';
import { CopyButton } from '@/components/copy-button';
import { FillDatabase } from '@/components/fill-database';
import { ActionMenu, menuItemClass } from '@/components/menu';
import { Notice } from '@/components/notice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export interface DatabaseItem {
  id: string;
  name: string;
  label: string;
  tone: 'good' | 'busy' | 'bad' | 'warning';
  detail: string;
  serviceNames: string[];
  verifyTls: boolean;
}

const ICONS = { good: CheckCircle2, busy: Loader2, warning: TriangleAlert, bad: XCircle };
const TONES = { good: 'text-success', busy: 'text-primary animate-spin', warning: 'text-warning', bad: 'text-danger' };

export function DatabaseList({ projectId, databases, services, programPort }: { projectId: string; databases: DatabaseItem[]; services: string[]; /** Set while database programs may connect. */ programPort: number | null }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(databases.length === 0 ? 'main' : '');
  const [pending, startTransition] = useTransition();

  return (
    <div className="space-y-3">
      {databases.length > 0 ? <ul className="divide-y rounded-lg border bg-card">{databases.map((database) => <DatabaseRow key={database.id} projectId={projectId} database={database} services={services} programPort={programPort} />)}</ul> : null}
      {creating ? (
        <form
          className="flex flex-wrap items-end gap-2.5 rounded-lg border bg-card px-4 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            startTransition(async () => {
              const result = await createDatabaseAction(projectId, { name: name.trim().toLowerCase(), serviceNames: services });
              if (result.ok) {
                toast.success('The database was created. Choose "Apply now" to use it.');
                setCreating(false);
              } else {
                toast.error(result.message);
              }
            });
          }}
        >
          <div><label htmlFor="database-name" className="field-label">Name</label><Input id="database-name" autoFocus required pattern="[a-z][a-z0-9\-]*" title="Lowercase letters, digits and dashes" value={name} className="h-9 w-52" onChange={(event) => setName(event.target.value)} /></div>
          <Button type="submit" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Create</Button>
          <Button type="button" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
        </form>
      ) : <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)}><Plus className="h-3.5 w-3.5" />Create PostgreSQL database</Button>}
    </div>
  );
}

function DatabaseRow({ projectId, database, services, programPort }: { projectId: string; database: DatabaseItem; services: string[]; programPort: number | null }) {
  const [filling, setFilling] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const Icon = ICONS[database.tone];
  const linked = database.serviceNames.length > 0;
  const perform = (work: () => Promise<ActionResult<unknown>>, done: string) => startTransition(async () => {
    const result = await work();
    if (result.ok) toast.success(done); else toast.error(result.message);
  });

  return (
    <li className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <span className="min-w-32 font-medium">{database.name}</span>
        <span className="inline-flex items-center gap-1.5 text-sm" title={database.detail}><Icon className={cn('h-4 w-4', TONES[database.tone])} aria-hidden="true" />{database.label}</span>
        <span className="flex-1 text-sm text-muted-foreground">{linked ? `Connected to ${database.serviceNames.join(', ')}${database.verifyTls ? ' with verified TLS' : ''}` : 'Not connected'}</span>
        {pending ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Working" /> : null}
        <ActionMenu label={`Actions for ${database.name}`}>
          <button type="button" role="menuitem" className={menuItemClass()} onClick={() => startTransition(async () => {
            const result = await revealDatabaseAction(projectId, database.id);
            if (result.ok) setAddress(result.data); else toast.error(result.message);
          })}><Eye className="h-4 w-4" />Show address and password</button>
          {database.tone === 'good' ? (
            <>
              <a role="menuitem" href={`/api/projects/${projectId}/databases/${database.id}/content`} download className={menuItemClass()}><Download className="h-4 w-4" />Download a copy</a>
              <button type="button" role="menuitem" className={menuItemClass()} onClick={() => setFilling(true)}><Upload className="h-4 w-4" />Fill from a file</button>
            </>
          ) : null}
          <button type="button" role="menuitem" className={menuItemClass()} onClick={() => perform(() => linkDatabaseAction(projectId, database.id, linked ? [] : services), linked ? 'Disconnected. Choose "Apply now" to use the change.' : 'Connected. Choose "Apply now" to use the change.')}><KeyRound className="h-4 w-4 opacity-0" />{linked ? 'Disconnect from the application' : 'Connect to the application'}</button>
          <button type="button" role="menuitem" className={menuItemClass()} onClick={() => perform(() => setDatabaseVerifyTls(projectId, database.id, !database.verifyTls), 'Saved. Choose "Apply now" to use the change.')}><KeyRound className="h-4 w-4 opacity-0" />{database.verifyTls ? 'Use a plain connection' : 'Use a verified TLS connection'}</button>
          <button type="button" role="menuitem" className={menuItemClass()} onClick={() => perform(() => rotateDatabaseAction(projectId, database.id), 'The password was changed. Choose "Apply now", or the application loses its connection.')}><KeyRound className="h-4 w-4" />Change password</button>
          <button type="button" role="menuitem" className={menuItemClass(true)} onClick={() => setConfirmation('')}><Trash2 className="h-4 w-4" />Delete database</button>
        </ActionMenu>
      </div>
      {database.tone === 'bad' || database.tone === 'warning' ? <p className="text-sm text-muted-foreground">{database.detail}</p> : null}
      {address ? (
        <Notice title="Address for applications of this project" actions={<Button type="button" size="sm" variant="ghost" onClick={() => setAddress(null)}>Hide</Button>}>
          <p className="flex items-center gap-1"><code className="break-all text-xs text-foreground">{address}</code><CopyButton value={address} /></p>
          {programPort ? <p className="mt-2 flex items-center gap-1"><code className="break-all text-xs text-foreground">{address.replace(/@[^/]+\//, `@localhost:${programPort}/`)}</code><CopyButton value={address.replace(/@[^/]+\//, `@localhost:${programPort}/`)} /></p> : null}
          <p className="mt-1">{programPort ? 'The second address is for database programs on this computer. Both contain the password.' : 'It contains the password. Programs outside this project cannot connect with it.'}</p>
        </Notice>
      ) : null}
      {filling ? <FillDatabase projectId={projectId} databaseId={database.id} name={database.name} onClose={() => setFilling(false)} /> : null}
      {confirmation !== null ? (
        <form className="flex flex-wrap items-end gap-2.5 rounded-md border border-danger/40 px-3 py-3" onSubmit={(event) => { event.preventDefault(); perform(() => deleteDatabaseAction(projectId, database.id), `${database.name} was deleted`); }}>
          <div><label htmlFor={`delete-${database.id}`} className="field-label">All data in this database is lost. Type <strong>{database.name}</strong> to confirm.</label><Input id={`delete-${database.id}`} autoFocus autoComplete="off" value={confirmation} className="h-9 max-w-xs" onChange={(event) => setConfirmation(event.target.value)} /></div>
          <Button type="submit" variant="destructive" disabled={pending || confirmation !== database.name}>Delete for good</Button>
          <Button type="button" variant="ghost" onClick={() => setConfirmation(null)}>Cancel</Button>
        </form>
      ) : null}
    </li>
  );
}
