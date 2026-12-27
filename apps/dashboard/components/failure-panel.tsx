import Link from '@/components/link';

import { Notice } from '@/components/notice';
import { RetryButton } from '@/components/retry-button';
import { Button } from '@/components/ui/button';
import { explainFailure, type RecoveryAction } from '@/lib/failure-help';
import type { DeploymentSummary, HostedProject } from '@/lib/hosting';

const LINKS: Partial<Record<RecoveryAction, { label: string; path: string }>> = {
  configuration: { label: 'Open settings', path: '/settings#resources' },
  settings: { label: 'Open settings', path: '/settings#values' },
  storage: { label: 'Open data', path: '/data' },
  access: { label: 'Open access', path: '/access' },
  versions: { label: 'Choose another version', path: '/versions' },
  logs: { label: 'Open logs', path: '/logs' }
};

interface FailurePanelProps {
  project: HostedProject;
  deployment: DeploymentSummary;
  /** Last messages of the build or the application. */
  output: string[];
  previousVersionRuns: boolean;
}

export function FailurePanel({ project, deployment, output, previousVersionRuns }: FailurePanelProps) {
  const help = explainFailure(deployment.errorCode, deployment.errorMessage, output.join('\n'));
  const links = help.actions.map((action) => LINKS[action]).filter((link) => link !== undefined)
    .filter((link, index, all) => all.findIndex((other) => other.label === link.label) === index);
  const canRetry = help.actions.some((action) => action === 'retry' || action === 'source' || action === 'rebuild');

  return (
    <Notice
      level={previousVersionRuns ? 'warning' : 'error'}
      title={help.title}
      actions={(
        <>
          {canRetry ? <RetryButton projectId={project.id} fromFolder={project.sourceType === 'folder'} /> : null}
          {links.map((link) => <Button key={link.path} asChild size="sm" variant="outline"><Link href={`/projects/${project.id}${link.path}`}>{link.label}</Link></Button>)}
          <Button asChild size="sm" variant="outline"><Link href={`/assistant?project=${project.id}&about=failure`}>Ask the assistant</Link></Button>
        </>
      )}
    >
      <p>{help.reason} {previousVersionRuns ? 'The previous version is running, so the application can still be opened.' : 'Nothing is running at the moment.'}</p>
      {deployment.errorMessage ? <p className="mt-2 whitespace-pre-line break-words border-l-2 border-current/30 pl-3 font-mono text-xs text-foreground/90">{deployment.errorMessage.split('\n').slice(0, 5).join('\n')}</p> : null}
      <ul className="mt-2 list-disc space-y-1 pl-4 text-foreground">{help.steps.map((step) => <li key={step}>{step}</li>)}</ul>
      <details className="mt-3">
        <summary className="rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Technical details</summary>
        <p className="mt-2 text-xs">{deployment.errorCode}</p>
        <pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background p-3 font-mono text-xs text-foreground/90">{[deployment.errorMessage, '', ...output].join('\n').trim()}</pre>
      </details>
    </Notice>
  );
}
