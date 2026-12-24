import { CopyButton } from '@/components/copy-button';
import { parseAnswer, parseInline } from '@/lib/assistant';

function Inline({ text }: { text: string }) {
  return parseInline(text).map((part, index) => {
    if (part.type === 'code') return <code key={index} className="rounded bg-background px-1 py-0.5 font-mono text-xs">{part.text}</code>;
    if (part.type === 'bold') return <strong key={index} className="font-semibold">{part.text}</strong>;
    return part.text;
  });
}

export function AssistantAnswer({ text }: { text: string }) {
  return (
    <div className="space-y-3 break-words">
      {parseAnswer(text).map((block, index) => {
        if (block.type === 'code') {
          return (
            <div key={index} className="flex items-start gap-1 rounded-md bg-background p-3">
              <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-xs leading-5">{block.text}</pre>
              <CopyButton label="Copy" value={block.text} />
            </div>
          );
        }
        if (block.type === 'list') {
          const items = block.items.map((item, position) => <li key={position} className="whitespace-pre-line"><Inline text={item} /></li>);
          return block.ordered
            ? <ol key={index} start={block.start} className="list-decimal space-y-1 pl-5">{items}</ol>
            : <ul key={index} className="list-disc space-y-1 pl-5">{items}</ul>;
        }
        return <p key={index} className={block.type === 'heading' ? 'font-semibold' : 'whitespace-pre-line'}><Inline text={block.text} /></p>;
      })}
    </div>
  );
}
