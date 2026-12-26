import { createRedisService, type ProjectServiceDefinition } from '@vcloudrunner/shared-types';
import { describe, expect, it } from 'vitest';

import { fromDraft, toDraft } from './configuration';

const web: ProjectServiceDefinition = {
  name: 'app', kind: 'web', exposure: 'public', sourceRoot: 'client', build: { kind: 'static', buildCommand: 'npm run build' },
  runtime: { containerPort: 8080, memoryMb: 256, cpuMillicores: 500, restartPolicy: 'always' }, volumes: [{ name: 'uploads', mountPath: '/app/uploads' }]
};

describe('the configuration form', () => {
  it('saves what it does not show as it was', () => {
    for (const service of [web, createRedisService()]) {
      expect(fromDraft(toDraft(service, 0))).toEqual(service);
    }
  });

  it('cleans up what a person typed', () => {
    const draft = { ...toDraft(web, 0), name: ' shop ', sourceRoot: '/apps/shop/', volumes: [{ name: '', mountPath: '/app/' }] };
    expect(fromDraft(draft)).toMatchObject({ name: 'shop', sourceRoot: 'apps/shop' });
    expect(fromDraft(draft).volumes).toBeUndefined();
  });
});
