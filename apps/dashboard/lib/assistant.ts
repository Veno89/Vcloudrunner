export interface DiffLine {
  type: 'same' | 'added' | 'removed' | 'gap';
  text: string;
}

/** A step the assistant suggests. Nothing happens before the person confirms it. */
export interface AssistantAction {
  id: string;
  title: string;
  reason: string | null;
  details: string[];
  warning: string | null;
  confirmation: string | null;
  input: { label: string } | null;
  files: Array<{ path: string; isNew: boolean; lines: DiffLine[] }> | null;
  status: 'suggested' | 'running' | 'done' | 'failed' | 'dismissed';
  result: string | null;
  canUndo: boolean;
}

export interface AssistantMessage {
  id: string;
  from: 'person' | 'assistant';
  text: string;
  at: string;
  actions: AssistantAction[];
}

export interface AssistantConversation {
  helperConnected: boolean;
  answering: boolean;
  messages: AssistantMessage[];
  error: { code: string; message: string } | null;
}

/** Whether something is going on that the page has to ask about again. */
export function isWorking(conversation: AssistantConversation): boolean {
  return conversation.answering || conversation.messages.some((message) => message.actions.some((action) => action.status === 'running'));
}

/** Once every suggested step was decided and at least one was tried, it makes sense to ask how it went. */
export function canFollowUp(conversation: AssistantConversation): boolean {
  const actions = conversation.messages.at(-1)?.actions ?? [];
  return !isWorking(conversation) && actions.every((action) => action.status !== 'suggested') && actions.some((action) => action.status === 'done' || action.status === 'failed');
}

/** Problems that installing or signing in to Claude Code solves. */
export function needsSetup(code: string | undefined): boolean {
  return code === 'NOT_INSTALLED' || code === 'NOT_SIGNED_IN' || code === 'NOT_A_PLAN';
}

export type AnswerBlock =
  | { type: 'text' | 'heading' | 'code'; text: string }
  | { type: 'list'; ordered: boolean; start: number; items: string[] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBER = /^\s*(\d{1,3})[.)]\s+(.*)$/;

/**
 * Reads the few formats the assistant is asked to use. Everything else stays visible as plain text,
 * also links and images: an answer is based on logs, and must not be able to load or open anything.
 */
export function parseAnswer(answer: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  const lines = answer.replace(/\r\n/g, '\n').split('\n');
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push({ type: 'text', text: paragraph.join('\n') });
    paragraph = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (/^\s*```/.test(line)) {
      endParagraph();
      const code: string[] = [];
      for (index += 1; index < lines.length && !/^\s*```\s*$/.test(lines[index]!); index += 1) code.push(lines[index]!);
      blocks.push({ type: 'code', text: code.join('\n') });
      continue;
    }

    const heading = /^#{1,6}\s+(.*)$/.exec(line)?.[1];
    const number = NUMBER.exec(line);
    const item = number?.[2] ?? BULLET.exec(line)?.[1];
    const last = blocks.at(-1);
    if (heading) {
      endParagraph();
      blocks.push({ type: 'heading', text: heading });
    } else if (item) {
      endParagraph();
      const previous = blocks.at(-1);
      if (previous?.type === 'list' && previous.ordered === Boolean(number)) previous.items.push(item);
      // A code block between two steps must not start the numbers again.
      else blocks.push({ type: 'list', ordered: Boolean(number), start: number ? Number(number[1]) : 1, items: [item] });
    } else if (line.trim() === '') {
      endParagraph();
    } else if (/^\s{2,}\S/.test(line) && paragraph.length === 0 && last?.type === 'list') {
      last.items[last.items.length - 1] += `\n${line.trim()}`;
    } else {
      paragraph.push(line);
    }
  }
  endParagraph();
  return blocks;
}

export type TextPart = { type: 'text' | 'bold' | 'code'; text: string };

export function parseInline(text: string): TextPart[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).filter((part) => part !== '').map((part) =>
    part.length > 2 && part.startsWith('`') && part.endsWith('`') ? { type: 'code', text: part.slice(1, -1) }
      : part.length > 4 && part.startsWith('**') && part.endsWith('**') ? { type: 'bold', text: part.slice(2, -2) }
        : { type: 'text', text: part });
}
