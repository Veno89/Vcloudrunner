import { describe, expect, it } from 'vitest';

import { canFollowUp, isWorking, needsSetup, parseAnswer, parseInline, type AssistantAction, type AssistantConversation } from './assistant';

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

describe('steps the assistant suggests', () => {
  const conversation = (...statuses: Array<AssistantAction['status']>) => ({
    helperConnected: true, answering: false, error: null, messages: [{ id: 'm', from: 'assistant', text: '', at: '', actions: statuses.map((status) => ({ status })) }]
  }) as unknown as AssistantConversation;

  it('are watched while one runs', () => {
    expect(isWorking(conversation('suggested', 'running'))).toBe(true);
    expect(isWorking(conversation('suggested', 'done'))).toBe(false);
    expect(isWorking({ ...conversation(), answering: true })).toBe(true);
  });

  it('can be followed up once all of them were decided and one was tried', () => {
    expect(canFollowUp(conversation('done', 'dismissed'))).toBe(true);
    expect(canFollowUp(conversation('failed'))).toBe(true);
    for (const statuses of [[], ['dismissed'], ['done', 'suggested'], ['done', 'running']] as Array<Array<AssistantAction['status']>>) {
      expect(canFollowUp(conversation(...statuses))).toBe(false);
    }
  });
});
