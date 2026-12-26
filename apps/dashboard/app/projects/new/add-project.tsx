'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Box, FolderOpen, GitBranch, Loader2, Plus, Trash2 } from 'lucide-react';

import { analyzeRepository, launchProject } from '@/app/hosting-actions';
import { GitHubRepoPicker } from '@/components/github-repo-picker';
import { Notice } from '@/components/notice';
import { TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { GitHubConnection } from '@/lib/github';
import type { CapacitySource } from '@/lib/capacity';
import type { LaunchRequest } from '@/lib/hosting';
import { describeImport } from '@/lib/folder-import-text';
import { useFolderImport } from '@/lib/use-folder-import';
import { cn } from '@/lib/utils';
import { ReviewForm, type ReviewSource } from './review-form';

type Source = 'folder' | 'git' | 'image';

const SOURCES: Array<{ id: Source; label: string; description: string; icon: typeof Box }> = [
  { id: 'folder', label: 'Folder on this computer', description: 'The simplest way. No Git needed.', icon: FolderOpen },
  { id: 'git', label: 'Git repository', description: 'From GitHub or another Git server.', icon: GitBranch },
  { id: 'image', label: 'Docker image', description: 'A program somebody already packaged.', icon: Box }
];

export function AddProject({ folderHelperConnected, capacity, github }: { folderHelperConnected: boolean; capacity: CapacitySource; github: GitHubConnection | null }) {
  const [source, setSource] = useState<Source>('folder');
  const [review, setReview] = useState<ReviewSource | null>(null);
  const folder = useFolderImport((copy) => setReview({ type: 'folder', copy }));

  if (review) {
    return <ReviewForm key={review.type === 'folder' ? review.copy.id : review.repositoryUrl} source={review} capacity={capacity} onBack={() => setReview(null)} />;
  }

  return (
    <div className="space-y-6">
      <div role="radiogroup" aria-label="Where is the project?" className="grid gap-2.5 sm:grid-cols-3">
        {SOURCES.map(({ id, label, description, icon: Icon }) => (
          <label key={id} className={cn('flex cursor-pointer gap-3 rounded-lg border px-4 py-3.5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring', source === id ? 'border-primary bg-primary/10' : 'bg-card hover:bg-accent')}>
            <input type="radio" name="source" className="sr-only" checked={source === id} onChange={() => setSource(id)} />
            <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', source === id ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
            <span><span className="block font-medium">{label}</span><span className="block text-xs text-muted-foreground">{description}</span></span>
          </label>
        ))}
      </div>

      {source === 'folder' ? (
        <section className="space-y-4">
          {!folderHelperConnected && folder.state.phase !== 'working' ? (
            <Notice level="warning" title="The folder helper is not running">Start Vcloudrunner from its shortcut on this computer. The helper opens the folder window and copies the files. It is only needed for that.</Notice>
          ) : null}
          {folder.state.phase === 'error' ? <Notice level="error" title="The folder could not be used">{folder.state.message}</Notice> : null}
          {folder.state.phase === 'working' ? (
            <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-4">
              <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden="true" />
              <p className="font-medium">{describeImport(folder.state.current)}</p>
              <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => void folder.cancel()}>Cancel</Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Button type="button" size="lg" onClick={() => void folder.start()}><FolderOpen className="h-4 w-4" />Choose folder</Button>
              <p className="text-sm text-muted-foreground">Nothing is started yet. You see a summary first. This does not change your folder.</p>
            </div>
          )}
        </section>
      ) : source === 'git' ? <GitForm github={github} onReview={setReview} /> : <ImageForm />}
    </div>
  );
}

function useLaunch() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const launch = (request: LaunchRequest) => {
    setError(null);
    startTransition(async () => {
      const result = await launchProject(request);
      if (result.ok) {
        router.push(`/projects/${result.data.projectId}`);
      } else {
        setError(result.message);
      }
    });
  };
  return { launch, error, pending };
}

function SubmitRow({ pending, error }: { pending: boolean; error: string | null }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="submit" size="lg" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{pending ? 'Preparing' : 'Deploy'}</Button>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
    </div>
  );
}

/** Looks at the repository first, so that settings and a database are there before the first start. */
function GitForm({ github, onReview }: { github: GitHubConnection | null; onReview: (source: ReviewSource) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('main');
  const [repository, setRepository] = useState<{ fullName: string; installationId: number } | null>(null);

  return (
    <form
      className="max-w-xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const source = { repositoryUrl: url.trim(), branch: branch.trim() || 'main', ...(repository ? { githubInstallationId: repository.installationId } : {}) };
          const result = await analyzeRepository(source);
          if (result.ok) onReview({ type: 'git', ...source, analysis: result.data }); else setError(result.message);
        });
      }}
    >
      {github ? (
        <fieldset>
          <legend className="field-label">Your repositories on GitHub</legend>
          <GitHubRepoPicker
            installations={github.installations} installUrl={github.installUrl} selected={repository}
            onClear={() => { setRepository(null); setUrl(''); }}
            onSelect={(repo, installationId) => { setRepository({ fullName: repo.fullName, installationId }); setUrl(repo.cloneUrl); setBranch(repo.defaultBranch); }}
          />
        </fieldset>
      ) : null}
      {repository ? null : <TextField label={github ? 'Or the address of a repository' : 'Address of the repository'} type="url" value={url} onChange={setUrl} placeholder="https://github.com/name/project" required hint="Public repositories work without an account." />}
      <div className="max-w-60"><TextField label="Branch" value={branch} onChange={setBranch} /></div>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="lg" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{pending ? 'Looking at the repository' : 'Continue'}</Button>
          {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        </div>
        <p className="text-sm text-muted-foreground">Nothing is started yet. You see a summary first.</p>
      </div>
    </form>
  );
}

function ImageForm() {
  const { launch, error, pending } = useLaunch();
  const [image, setImage] = useState('');
  const [port, setPort] = useState('80');
  const [name, setName] = useState('');
  const [storage, setStorage] = useState('');
  const [settings, setSettings] = useState<Array<{ key: string; value: string }>>([]);
  const [database, setDatabase] = useState(false);
  const [databaseKey, setDatabaseKey] = useState('DATABASE_URL');
  const change = (index: number, values: Partial<{ key: string; value: string }>) => setSettings((current) => current.map((setting, position) => (position === index ? { ...setting, ...values } : setting)));
  const suggestedName = image.split('@')[0]!.split(':')[0]!.split('/').at(-1) ?? '';

  return (
    <form
      className="max-w-xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        launch({
          name: name.trim() || suggestedName || 'My project',
          source: { type: 'image', image: image.trim() },
          services: [{
            name: 'app', kind: 'web', exposure: 'public', sourceRoot: '.', runtime: { containerPort: Number(port) || 80 },
            ...(storage.trim() ? { volumes: [{ name: 'data', mountPath: storage.trim() }] } : {})
          }],
          settings: settings.filter((setting) => setting.key.trim() !== '').map((setting) => ({ key: setting.key.trim(), from: 'value' as const, value: setting.value })),
          databases: database ? [{ name: 'main', envKey: databaseKey.trim() || 'DATABASE_URL', serviceNames: ['app'] }] : []
        });
      }}
    >
      <TextField label="Image" mono value={image} onChange={setImage} placeholder="ghost:5-alpine" required hint="A name from Docker Hub or the full address of another registry. Only use images you trust." />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Port of the web page" type="number" value={port} onChange={setPort} hint="Listed on the page of the image." />
        <TextField label="Name" value={name} onChange={setName} placeholder={suggestedName || 'My project'} />
      </div>
      <TextField label="Folder to keep between updates" mono value={storage} onChange={setStorage} placeholder="None" hint="Where the program stores its data, for example /var/lib/ghost/content" />
      <fieldset className="space-y-2">
        <legend className="field-label">Settings</legend>
        <p className="text-xs text-muted-foreground">Values the program needs from the start, such as a first password. The page of the image lists them as environment variables.</p>
        {settings.map((setting, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input aria-label="Name of the setting" required value={setting.key} placeholder="ADMIN_PASSWORD" pattern="[A-Za-z_][A-Za-z0-9_]*" title="Letters, digits and underscores" spellCheck={false} autoComplete="off" className="font-mono text-[0.8125rem]" onChange={(event) => change(index, { key: event.target.value })} />
            <Input aria-label="Value" value={setting.value} spellCheck={false} autoComplete="off" className="font-mono text-[0.8125rem]" onChange={(event) => change(index, { value: event.target.value })} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${setting.key || 'setting'}`} onClick={() => setSettings((current) => current.filter((_item, position) => position !== index))}><Trash2 className="h-4 w-4" /></Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={() => setSettings((current) => [...current, { key: '', value: '' }])}><Plus className="h-3.5 w-3.5" />Add setting</Button>
      </fieldset>
      <div className="space-y-2">
        <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={database} onChange={(event) => setDatabase(event.target.checked)} /><span><span className="block font-medium">Create a PostgreSQL database</span><span className="block text-sm text-muted-foreground">Only if the program can use an address like postgresql://... in one setting.</span></span></label>
        {database ? <div className="max-w-xs pl-7"><TextField label="Setting that receives the address" mono value={databaseKey} onChange={setDatabaseKey} /></div> : null}
      </div>
      <SubmitRow pending={pending} error={error} />
    </form>
  );
}
