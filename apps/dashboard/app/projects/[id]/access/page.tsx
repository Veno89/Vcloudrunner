import { CircleCheck, CircleDashed } from 'lucide-react';
import type { AccessState } from '@vcloudrunner/shared-types';

import { AccessPassword } from '@/components/access-password';
import { CopyButton } from '@/components/copy-button';
import { DomainManager } from '@/components/domain-manager';
import { HomeDevicesForm } from '@/components/home-devices-form';
import { KeepLast } from '@/components/keep-last';
import { LocalHttpsForm } from '@/components/local-https-form';
import { VisibilityForm } from '@/components/visibility-form';
import { hostingApi } from '@/lib/hosting-api';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

const TUNNEL: Record<AccessState['tunnel'], { text: string; done: boolean }> = {
  off: { text: 'The tunnel is off.', done: false },
  connecting: { text: 'The tunnel is starting, or cannot reach Cloudflare. If this stays, turn it on again with a new token.', done: false },
  connected: { text: 'The tunnel is connected.', done: true }
};

export default async function AccessPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { project, overview } = await loadProject(params.id);
  const saved = project ? await hostingApi<Array<{ id: string; host: string }>>('GET', `/projects/${project.id}/domains`).catch(() => null) : null;
  if (!project || !saved) {
    return <KeepLast quiet problem={{ title: 'The addresses could not be loaded' }} />;
  }
  const access = overview?.system?.access ?? null;
  const homeDevices = <HomeDevicesForm projectId={project.id} allowed={project.reachesHome === true} wall={access?.wall ?? null} />;
  if (!project.addresses.local) {
    return <KeepLast quiet><div className="max-w-2xl space-y-8"><p className="text-sm text-muted-foreground">This project has no web page, so it has no address. Its services are only reachable by each other.</p>{homeDevices}</div></KeepLast>;
  }

  const localHost = new URL(project.addresses.local).hostname;
  const domains = saved.filter((domain) => domain.host !== localHost && !domain.host.endsWith('.localhost'));

  return (
    <KeepLast quiet>
      <div className="max-w-2xl space-y-8">
        <VisibilityForm key={project.visibility} hasPassword={project.hasPassword === true} projectId={project.id} projectName={project.name} visibility={project.visibility} networkAddresses={project.addresses.network} hostKnown={Boolean(overview?.host)} access={access} />

        <AccessPassword projectId={project.id} active={project.hasPassword === true} />

        <section aria-labelledby="internet" className="space-y-3">
          <h2 id="internet" className="text-sm font-semibold">Own domain on the internet</h2>
          {project.visibility === 'public' ? <Steps tunnel={access?.tunnel ?? 'off'} /> : <p className="text-sm text-muted-foreground">Domains are used while the application is set to &quot;Internet&quot;. You can prepare them now.</p>}
          <DomainManager projectId={project.id} domains={domains} />
        </section>

        {homeDevices}

        <LocalHttpsForm projectId={project.id} enabled={project.localHttps} />
      </div>
    </KeepLast>
  );
}

function Steps({ tunnel }: { tunnel: AccessState['tunnel'] }) {
  const state = TUNNEL[tunnel];
  const Icon = state.done ? CircleCheck : CircleDashed;
  return (
    <div className="space-y-3 text-sm">
      <p className="flex items-center gap-2"><Icon className={`h-4 w-4 ${state.done ? 'text-success' : 'text-warning'}`} aria-hidden="true" />{state.text}</p>
      <details open={!state.done}>
      <summary className="w-fit rounded-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{state.done ? 'Show the steps for another domain' : 'How to set it up'}</summary>
      <ol className="mt-3 list-decimal space-y-2 pl-5 text-muted-foreground">
        <li>Create a free account at Cloudflare and add your domain there.</li>
        <li>In the Cloudflare dashboard, create a tunnel. Copy the long token from the install command it shows. On this computer, open &quot;Vcloudrunner - More actions&quot;, choose Internet access and paste the token.</li>
        <li>Add a public hostname to the tunnel, for example www.example.com. Choose the type HTTP and enter this address: <span className="inline-flex items-center gap-1 text-foreground"><code className="rounded bg-muted px-1 py-0.5">caddy:8081</code><CopyButton value="caddy:8081" /></span></li>
        <li>Add the same domain below and choose Check.</li>
      </ol>
      <p className="mt-3 text-muted-foreground">Your router does not have to be changed. The tunnel carries websites and WebSocket connections, but no other game traffic such as UDP.</p>
      </details>
    </div>
  );
}
