import { useState } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';
import type { InteractionRequestEnvelope, QuestionAnswer } from '@pigcode/agent-native';

export function DirectorInteraction({
  request,
  onDone,
}: {
  request: InteractionRequestEnvelope;
  onDone: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, QuestionAnswer>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const tool = request.kind === 'approval' ? request.payload.payload : null;
  const questions = request.kind === 'question' ? request.payload.questions : [];
  const complete = questions.every(
    ({ id }) => answers[id]?.customText?.trim() || answers[id]?.selected?.length,
  );

  const submit = async (allow: boolean) => {
    if (pending) return;
    setPending(true);
    try {
      await window.videoflow.resolveInteraction({
        requestId: request.requestId,
        response: tool
          ? { decision: allow ? 'allow-once' : 'deny' }
          : { answered: allow, answers: allow ? questions.map(({ id }) => answers[id]) : [] },
      });
      onDone();
    } catch (err) {
      setPending(false);
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--warn)] bg-[var(--warn-soft)] p-3">
      <div className="flex items-center gap-1.5 font-medium text-[var(--warn)]">
        <ShieldAlert className="h-3.5 w-3.5" />
        {tool ? `确认操作 · ${tool.toolName}` : '导演需要你的回答'}
      </div>
      {tool && (
        <>
          {tool.summary && <p>{tool.summary}</p>}
          {(tool.command || tool.input != null) && (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-[var(--bg-canvas)] p-2 text-[11px]">
              {tool.command ?? JSON.stringify(tool.input, null, 2)}
            </pre>
          )}
        </>
      )}
      {questions.map((q) => (
        <fieldset key={q.id} className="space-y-1.5">
          <legend className="font-medium">{q.question}</legend>
          {q.options?.map(({ label, description }) => (
            <label key={label} className="flex cursor-pointer items-start gap-1.5">
              <input
                type={q.multiSelect ? 'checkbox' : 'radio'}
                name={q.id}
                checked={answers[q.id]?.selected?.includes(label) ?? false}
                onChange={(e) => {
                  const selected = new Set(q.multiSelect ? answers[q.id]?.selected : []);
                  if (e.target.checked) selected.add(label);
                  else selected.delete(label);
                  setAnswers({
                    ...answers,
                    [q.id]: { ...answers[q.id], questionId: q.id, selected: [...selected] },
                  });
                }}
              />
              <span>
                {label}
                {description && <span className="block text-[var(--ink-secondary)]">{description}</span>}
              </span>
            </label>
          ))}
          <input
            className="vf-input px-2 py-1"
            placeholder="输入回答"
            aria-label={q.question}
            value={answers[q.id]?.customText ?? ''}
            onChange={(e) =>
              setAnswers({
                ...answers,
                [q.id]: {
                  ...answers[q.id],
                  questionId: q.id,
                  customText: e.target.value,
                },
              })
            }
          />
        </fieldset>
      ))}
      {error && (
        <p role="alert" className="text-[var(--err)]">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <button
          className="vf-btn-outline px-2.5 py-1 text-[11px]"
          disabled={pending}
          onClick={() => void submit(false)}
        >
          <X className="h-3 w-3" /> {tool ? '拒绝' : '跳过'}
        </button>
        <button
          className="vf-btn-primary px-2.5 py-1 text-[11px]"
          disabled={pending || !complete}
          onClick={() => void submit(true)}
        >
          <Check className="h-3 w-3" /> {tool ? '允许一次' : '提交回答'}
        </button>
      </div>
    </div>
  );
}
