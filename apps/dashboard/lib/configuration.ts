import type { ProjectServiceDefinition } from '@vcloudrunner/shared-types';

import type { EditableService } from '@/components/service-fields';

export const DEFAULT_PORT = 3000;

/** One service while somebody changes it. */
export interface ServiceDraft extends EditableService {
  id: number;
  name: string;
  exposure: ProjectServiceDefinition['exposure'];
  sourceRoot: string;
  /** A ready-made image next to the project, such as its Redis server. */
  image?: string;
  original?: ProjectServiceDefinition;
}

export function toDraft(service: ProjectServiceDefinition, id: number): ServiceDraft {
  return {
    id, name: service.name, kind: service.kind, exposure: service.exposure, sourceRoot: service.sourceRoot, original: service,
    ...(service.build ? { build: service.build } : {}),
    ...(service.image ? { image: service.image } : {}),
    port: service.runtime?.containerPort ?? DEFAULT_PORT,
    memoryMb: service.runtime?.memoryMb ?? 512,
    cpuMillicores: service.runtime?.cpuMillicores ?? 1000,
    volumes: service.volumes ?? []
  };
}

export function fromDraft(draft: ServiceDraft): ProjectServiceDefinition {
  const volumes = draft.volumes.filter((volume) => volume.name);
  return {
    name: draft.name.trim(),
    kind: draft.kind,
    exposure: draft.exposure,
    sourceRoot: draft.sourceRoot.trim().replace(/^\/+|\/+$/g, '') || '.',
    ...(draft.build ? { build: draft.build } : {}),
    ...(draft.image ? { image: draft.image } : {}),
    runtime: { ...draft.original?.runtime, containerPort: draft.port, memoryMb: draft.memoryMb, cpuMillicores: draft.cpuMillicores },
    ...(volumes.length > 0 ? { volumes } : {})
  };
}

export function newDraft(others: ServiceDraft[]): ServiceDraft {
  return { id: Math.max(0, ...others.map((draft) => draft.id)) + 1, name: '', kind: 'web', exposure: 'internal', sourceRoot: '.', port: DEFAULT_PORT, memoryMb: 512, cpuMillicores: 1000, volumes: [] };
}
