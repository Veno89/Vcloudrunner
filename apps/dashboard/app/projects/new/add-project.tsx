'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Box, FolderOpen, GitBranch, Loader2 } from 'lucide-react';

import { launchProject } from '@/app/hosting-actions';
import { GitHubRepoPicker } from '@/components/github-repo-picker';
import { Notice } from '@/components/notice';
import { TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';
import type { GitHubInstallation } from '@/lib/api/github';
import type { CapacitySource } from '@/lib/capacity';
import type { FolderImport, LaunchRequest } from '@/lib/hosting';
import { describeImport } from '@/lib/folder-import-text';
import { useFolderImport } from '@/lib/use-folder-import';
import { cn } from '@/lib/utils';
import { ReviewForm } from './review-form';

type Source = 'folder' | 'git' | 'image';

const SOURCES: Array<{ id: Source; label: string; description: string; icon: typeof Box }> = [
  { id: 'folder', label: 'Folder on this computer', description: 'The simplest way. No Git needed.', icon: FolderOpen },
  { id: 'git', label: 'Git repository', description: 'From GitHub or another Git server.', icon: GitBranch },
  { id: 'image', label: 'Docker image', description: 'A program somebody already packaged.', icon: Box }
];

export interface GitHubConnection {
  installations: GitHubInstallation[];
  installUrl: string | null;
}

export function AddProject({ folderHelperConnected, capacity, github }: { folderHelperConnected: boolean; capacity: CapacitySource; github: GitHubConnection | null }) {
  const [source, setSource] = useState<Source>('folder');
  const [review, setReview] = useState<FolderImport | null>(null);
  const folder = useFolderImport(setReview);

  if (review) {
    return <ReviewForm key={review.id} source={review} capacity={capacity} onBack={() => setReview(null)} />;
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
      ) : source === 'git' ? <GitForm github={github} /> : <ImageForm />}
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

function GitForm({ github }: { github: GitHubConnection | null }) {
  const { launch, error, pending } = useLaunch();
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('main');
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  const [repository, setRepository] = useState<{ fullName: string; installationId: number } | null>(null);
  const suggestedName = url.split('/').filter(Boolean).at(-1)?.replace(/\.git$/, '') ?? '';

  return (
    <form
      className="max-w-xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        launch({
          name: name.trim() || suggestedName || 'My project',
          source: { type: 'git', repositoryUrl: url.trim(), branch: branch.trim() || 'main', ...(repository ? { githubInstallationId: repository.installationId } : {}) },
          services: [{ name: 'app', kind: 'web', exposure: 'public', sourceRoot: folder.trim().replace(/^\/+|\/+$/g, '') || '.' }],
          settings: [], databases: []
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
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Branch" value={branch} onChange={setBranch} />
        <TextField label="Name" value={name} onChange={setName} placeholder={suggestedName || 'My project'} />
      </div>
      <TextField label="Folder inside the repository" mono value={folder} onChange={setFolder} placeholder="The whole repository" hint="Only for repositories that contain several projects." />
      <p className="text-sm text-muted-foreground">The type of application is detected during the first deployment. Add settings and a database afterwards if it needs them.</p>
      <SubmitRow pending={pending} error={error} />
    </form>
  );
}

function ImageForm() {
  const { launch, error, pending } = useLaunch();
  const [image, setImage] = useState('');
  const [port, setPort] = useState('80');
  const [name, setName] = useState('');
  const [storage, setStorage] = useState('');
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
          settings: [], databases: []
        });
      }}
    >
      <TextField label="Image" mono value={image} onChange={setImage} placeholder="ghost:5-alpine" required hint="A name from Docker Hub or the full address of another registry. Only use images you trust." />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Port of the web page" type="number" value={port} onChange={setPort} hint="Listed on the page of the image." />
        <TextField label="Name" value={name} onChange={setName} placeholder={suggestedName || 'My project'} />
      </div>
      <TextField label="Folder to keep between updates" mono value={storage} onChange={setStorage} placeholder="None" hint="Where the program stores its data, for example /var/lib/ghost/content" />
      <SubmitRow pending={pending} error={error} />
    </form>
  );
}
