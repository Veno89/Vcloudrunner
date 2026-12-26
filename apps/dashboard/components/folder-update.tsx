import { CircleCheck, TriangleAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { describeUpdate } from '@/lib/folder-import-text';
import type { FolderImport, HostedProject } from '@/lib/hosting';
import type { useFolderImport } from '@/lib/use-folder-import';

const CHOOSE_AGAIN = ['FOLDER_MISSING', 'FOLDER_UNKNOWN', 'DRIVE_MISSING'];

type Folder = ReturnType<typeof useFolderImport>;

/** Why the folder of a project could not be used, and what can be done instead. */
export function FolderProblem({ folder }: { folder: Folder }) {
  if (folder.state.phase !== 'error') {
    return null;
  }
  const { code, message } = folder.state;

  return (
    <div role="alert" className="max-w-sm rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-left text-sm">
      <p>{message}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {CHOOSE_AGAIN.includes(code) ? <Button type="button" size="sm" variant="outline" onClick={() => void folder.again({ chooseFolder: true })}>Choose folder</Button> : null}
        {code === 'FETCH_FAILED' ? (
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => void folder.again({})}>Try again</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void folder.again({ folderAsItIs: true })}>Update with the folder as it is</Button>
          </>
        ) : null}
        <Button type="button" size="sm" variant="ghost" onClick={folder.reset}>Close</Button>
      </div>
    </div>
  );
}

export interface FinishedUpdate {
  copy: FolderImport;
  /** The versions that existed before it. */
  before: string[];
}

/** Stays until it is closed, so that nobody has to watch the screen for the answer. */
export function UpdateResult({ update, project, onForce, onClose }: { update: FinishedUpdate; project: HostedProject; onForce: () => void; onClose: () => void }) {
  const { title, text, failed } = describeUpdate(update.copy, project, update.before);

  return (
    <div role="status" className="flex max-w-sm gap-2.5 rounded-md border border-border bg-card px-3 py-2 text-left text-sm">
      {failed ? <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" /> : <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />}
      <div>
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-muted-foreground">{text}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {update.copy.status === 'unchanged' ? <Button type="button" size="sm" variant="outline" onClick={onForce}>Update anyway</Button> : null}
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </div>
    </div>
  );
}
