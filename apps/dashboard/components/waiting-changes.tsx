import type { WaitingChanges as Needs } from '@vcloudrunner/shared-types';

import { applyChanges } from '@/app/hosting-actions';
import { ActionButton } from '@/components/action-button';
import { Notice } from '@/components/notice';

/** Stays until the running version uses everything that was changed. */
export function WaitingChanges({ projectId, needs }: { projectId: string; needs: Exclude<Needs, 'none'> }) {
  return (
    <Notice title="Changes are waiting" actions={<ActionButton action={applyChanges.bind(null, projectId)} size="sm" success="The changes are being applied">Apply now</ActionButton>}>
      {needs === 'restart'
        ? 'The running version still uses the earlier settings. Applying them restarts the application, which takes a few seconds.'
        : 'They become part of the application, so it has to be built again. The current version keeps running until the new one is ready.'}
    </Notice>
  );
}
