import { describe, expect, it } from 'vitest';

import { normalizeRedirectTarget } from './redirect-target';

describe('normalizeRedirectTarget', () => {
  it('keeps pages of the dashboard', () => {
    expect(normalizeRedirectTarget('/projects/1?tab=2')).toBe('/projects/1?tab=2');
  });

  it('never leads to another website', () => {
    for (const target of ['https://example.com', '//example.com', '/\\example.com', 'projects', '', null, undefined]) {
      expect(normalizeRedirectTarget(target)).toBe('/');
    }
  });
});
