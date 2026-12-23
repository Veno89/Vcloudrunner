import Link from 'next/link';

import { LocalHttpsForm } from '@/components/local-https-form';
import { VisibilityForm } from '@/components/visibility-form';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

export default async function AccessPage({ params }: { params: { id: string } }) {
  const { project, overview } = await loadProject(params.id);
  if (!project) {
    return null;
  }
  if (!project.addresses.local) {
    return <p className="text-sm text-muted-foreground">This project has no web page, so it has no address. Its services are only reachable by each other.</p>;
  }

  return (
    <div className="max-w-2xl space-y-6">
      <VisibilityForm projectId={project.id} projectName={project.name} visibility={project.visibility} networkAddresses={project.addresses.network} hostKnown={Boolean(overview?.host)} />
      <LocalHttpsForm projectId={project.id} enabled={project.localHttps} />
      <section className="space-y-1.5">
        <h2 className="text-sm font-semibold">Own domains</h2>
        <p className="text-sm text-muted-foreground">Connect an address such as www.example.com. It is only used while the application is visible on the internet.</p>
        <Link href={`/projects/${project.id}/domains`} className="text-sm text-primary hover:underline">Manage domains</Link>
      </section>
    </div>
  );
}
