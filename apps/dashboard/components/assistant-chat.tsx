'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { askAssistant, clearAssistant } from '@/app/hosting-actions';
import { AssistantActionCard } from '@/components/assistant-action-card';
import { AssistantAnswer } from '@/components/assistant-answer';
import { CopyButton } from '@/components/copy-button';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { canFollowUp, isWorking, needsSetup, type AssistantConversation } from '@/lib/assistant';

const POLL_MS = 2_000;
const SUGGESTIONS = ['Is anything wrong at the moment?', 'Update all my applications.', 'Back up everything every night.', 'How do I open an application on my phone?'];
const FOLLOW_UP = 'Did it work? If not, what is the next step?';

function Command({ value }: { value: string }) {
  return (
    <span className="mt-1 flex items-center gap-1 rounded-md bg-background py-1 pl-3 pr-1">
      <code className="min-w-0 flex-1 break-all font-mono text-xs text-foreground">{value}</code>
      <CopyButton label="Copy command" value={value} />
    </span>
  );
}

function SetupSteps() {
  return (
    <ol className="list-decimal space-y-2 pl-5">
      <li>Open PowerShell from the Start menu. If Claude Code is not installed yet, enter:<Command value="irm https://claude.ai/install.ps1 | iex" /></li>
      <li>Close PowerShell and open it again. Then sign in with the account of your Claude plan:<Command value="claude auth login" /></li>
      <li>Come back here and ask again.</li>
    </ol>
  );
}

interface AssistantChatProps {
  initial: AssistantConversation;
  projects: Array<{ id: string; name: string; hasFolder: boolean }>;
  initialProject: string;
  initialQuestion: string;
}

export function AssistantChat({ initial, projects, initialProject, initialQuestion }: AssistantChatProps) {
  const [conversation, setConversation] = useState(initial);
  const [question, setQuestion] = useState(initialQuestion);
  const [projectId, setProjectId] = useState(initialProject);
  const [includeCode, setIncludeCode] = useState(true);
  const [sending, startSending] = useTransition();
  const [acting, setActing] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const { messages, answering, error, helperConnected } = conversation;
  const working = isWorking(conversation);
  const busy = sending || acting || working;
  const hasFolder = projects.some((project) => project.id === projectId && project.hasFolder);

  useEffect(() => {
    // A step that runs answers by itself. Asking in between would only show what is known already.
    if (!working || acting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const response = await fetch('/api/assistant', { cache: 'no-store' }).catch(() => null);
      const next = response?.ok ? await response.json().catch(() => null) as AssistantConversation | null : null;
      if (stopped) return;
      if (next) setConversation(next);
      // Without news, for example while the platform restarts, it simply asks again.
      if (!next || isWorking(next)) timer = setTimeout(() => void load(), POLL_MS);
    };
    timer = setTimeout(() => void load(), POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [working, acting]);

  const lastAnswer = messages.at(-1)?.from === 'assistant' ? messages.at(-1)!.id : null;
  useEffect(() => {
    // An answer is read from its beginning. The steps below it can be longer than the window.
    if (lastAnswer) document.getElementById(`message-${lastAnswer}`)?.scrollIntoView({ block: 'start' });
    else if (messages.length > 0) end.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length, answering, lastAnswer]);

  const ask = (text: string) => {
    if (busy || text.trim() === '') return;
    startSending(async () => {
      const result = await askAssistant({
        question: text.trim(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(projectId ? { projectId, includeCode: hasFolder && includeCode } : {})
      });
      if (result.ok) {
        setConversation(result.data);
        setQuestion('');
      } else {
        toast.error(result.message);
      }
    });
  };

  const startAgain = () => startSending(async () => {
    const result = await clearAssistant();
    if (result.ok) setConversation({ helperConnected, answering: false, messages: [], error: null });
    else toast.error(result.message);
  });

  const lastQuestion = messages.at(-1)?.from === 'person' ? messages.at(-1)!.text : null;

  return (
    <>
      <PageHeader
        title="Assistant"
        description="Ask a question, or say what you want done. The assistant suggests each step, and nothing changes until you confirm it."
        actions={messages.length > 0 ? <Button type="button" variant="outline" size="sm" disabled={sending || acting} onClick={startAgain}>{answering ? 'Stop and start again' : 'New conversation'}</Button> : null}
      />

      {helperConnected ? null : <Notice level="warning" title="The folder helper is not running">The assistant needs it. Start Vcloudrunner from its shortcut on the desktop.</Notice>}

      {messages.length > 0 ? (
        <div role="log" aria-label="Conversation" className="space-y-4">
          {messages.map((message) => message.from === 'person' ? (
            <div key={message.id} className="ml-auto w-fit max-w-[85%] whitespace-pre-line break-words rounded-lg bg-accent px-4 py-2.5"><span className="sr-only">You: </span>{message.text}</div>
          ) : (
            <div key={message.id} id={`message-${message.id}`} className="scroll-mt-20 space-y-3 md:scroll-mt-4">
              <div className="rounded-lg border bg-card px-4 py-3"><span className="sr-only">Assistant: </span><AssistantAnswer text={message.text} /></div>
              {message.actions.map((action) => <AssistantActionCard key={action.id} action={action} disabled={busy} onBusy={setActing} onChange={setConversation} />)}
            </div>
          ))}
          {answering ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Claude is working on it. With code, this can take several minutes.</p> : null}
          {canFollowUp(conversation) ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => ask(FOLLOW_UP)}>Ask whether it worked</Button> : null}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((text) => <Button key={text} type="button" variant="outline" size="sm" className="h-auto whitespace-normal py-1.5 text-left" disabled={busy} onClick={() => setQuestion(text)}>{text}</Button>)}
        </div>
      )}

      {error ? (
        <Notice
          level={needsSetup(error.code) ? 'info' : 'warning'} title={needsSetup(error.code) ? 'Connect your Claude plan' : 'There is no answer'}
          actions={lastQuestion ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => ask(lastQuestion)}>Ask again</Button> : null}
        >
          <p>{error.message}</p>
          {needsSetup(error.code) ? <div className="mt-2"><SetupSteps /></div> : null}
        </Notice>
      ) : null}
      <div ref={end} />

      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); ask(question); }}>
        {projects.length > 0 ? (
          <div>
            <label htmlFor="assistant-project" className="field-label">What is it about?</label>
            <Select id="assistant-project" containerClassName="max-w-xs" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">Everything</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </Select>
            {hasFolder ? (
              <label className="mt-2 flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]" checked={includeCode} onChange={(event) => setIncludeCode(event.target.checked)} />
                <span>Let Claude read the code of this project and suggest changes<span className="block text-xs text-muted-foreground">It works in a copy. Files with passwords, such as .env, are left out.</span></span>
              </label>
            ) : null}
          </div>
        ) : null}
        <div>
          <label htmlFor="assistant-question" className="field-label">Your question or task</label>
          <textarea
            id="assistant-question" value={question} rows={3} maxLength={4_000} aria-describedby="assistant-privacy"
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                ask(question);
              }
            }}
            className="w-full rounded-md border border-input bg-background p-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <Button type="submit" disabled={busy || !helperConnected || question.trim() === ''}>{sending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}Ask</Button>
        <p id="assistant-privacy" className="max-w-prose text-xs text-muted-foreground">
          Your question, the state of your projects and the newest log lines are sent to Claude by Claude Code on this computer, with the code it reads if you allow that. This counts towards the limits of your Claude plan. Known passwords and keys are removed from logs first. Other private data is not recognised.
        </p>
      </form>

      <details>
        <summary className="rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Setting it up for the first time</summary>
        <div className="mt-2 text-sm text-muted-foreground"><SetupSteps /></div>
      </details>
    </>
  );
}
