import { useState } from 'react';
import type { ScriptDraft } from '@shared/director-choice';

type Props = {
  seq: number;
  thread: string;
  canvas: string;
  original: string;
  disabled: boolean;
  saving: (busy: boolean) => void;
  done: (version: ScriptDraft) => Promise<void>;
};
export function RevisionEditor({ seq, thread, canvas, original, disabled, saving, done }: Props) {
  const [open, show] = useState(false);
  const [text, update] = useState(original);
  const [status, note] = useState('');
  const [saved, mark] = useState('');
  const submit = async () => {
    if (!text.trim() || disabled) return;
    saving(true);
    note('');
    try {
      const version = await window.videoflow.correctDraft(thread, seq, canvas, text);
      mark(version.title);
      show(false);
      await done(version);
    } catch (e) {
      note(String(e).replace(/^.*?Error: /, ''));
    } finally {
      saving(false);
    }
  };
  if (saved) return <p className="wf-revision">校订内容已存为{saved}</p>;
  if (!open)
    return (
      <div className="wf-actions">
        <button disabled={disabled} onClick={() => show(true)}>
          校订后另存
        </button>
        <span>沿用原稿的锁定条件</span>
      </div>
    );
  return (
    <section className="wf-revision">
      <p>本机校订 · 只保存新稿，不调用模型</p>
      <textarea
        className="vf-input"
        aria-label="校订剧本"
        rows={7}
        maxLength={60000}
        value={text}
        onChange={(e) => update(e.target.value)}
      />
      {status && <p role="alert">{status}</p>}
      <div className="wf-actions">
        <button disabled={disabled} onClick={() => show(false)}>
          收起
        </button>
        <button disabled={!text.trim() || disabled} onClick={() => void submit()}>
          另存剧本
        </button>
      </div>
    </section>
  );
}
