import { describe, expect, it } from 'vitest';

import { needsSetup, parseAnswer, parseInline } from './assistant';

describe('answers of the assistant', () => {
  it('are split into paragraphs, lists and code', () => {
    expect(parseAnswer('The cause.\nMore.\n\n## Steps\n1. Open it\n2. Run this:\n```sh\nnpm install\n\n# not a heading\n```\n3. Deploy\n- a\n- b\n  still b')).toEqual([
      { type: 'text', text: 'The cause.\nMore.' },
      { type: 'heading', text: 'Steps' },
      { type: 'list', ordered: true, start: 1, items: ['Open it', 'Run this:'] },
      { type: 'code', text: 'npm install\n\n# not a heading' },
      { type: 'list', ordered: true, start: 3, items: ['Deploy'] },
      { type: 'list', ordered: false, start: 1, items: ['a', 'b\nstill b'] }
    ]);
  });

  it('keep a code block that never ends', () => {
    expect(parseAnswer('```\nabc')).toEqual([{ type: 'code', text: 'abc' }]);
  });

  it('never turn links, images or markup into something that loads or opens', () => {
    const text = '![x](https://evil.example/?d=1) [here](javascript:alert(1)) <img src=x>';
    expect(parseAnswer(text)).toEqual([{ type: 'text', text }]);
    expect(parseInline(text)).toEqual([{ type: 'text', text }]);
  });

  it('show bold text and names of settings', () => {
    expect(parseInline('Set **PORT** to `3000`, 2 ** 3')).toEqual([
      { type: 'text', text: 'Set ' }, { type: 'bold', text: 'PORT' }, { type: 'text', text: ' to ' }, { type: 'code', text: '3000' }, { type: 'text', text: ', 2 ** 3' }
    ]);
  });
});

it('only problems with the program lead to the setup', () => {
  expect(['NOT_INSTALLED', 'NOT_SIGNED_IN', 'NOT_A_PLAN', 'PLAN_LIMIT', undefined].map(needsSetup)).toEqual([true, true, true, false, false]);
});
