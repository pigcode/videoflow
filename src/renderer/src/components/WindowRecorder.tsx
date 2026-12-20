import { useEffect, useState } from 'react';
import { Video, Square } from 'lucide-react';

export function WindowRecorder() {
  const [since, setSince] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    let live = true;
    const sync = async () => {
      const start = await window.videoflow.windowRecording?.('status');
      if (!live) return;
      setSince(start ?? null);
      setElapsed(start ? Math.floor((Date.now() - start) / 1000) : 0);
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 1000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!since) return;
    const mark = (event: MouseEvent) => {
      const circle = document.createElement('span');
      Object.assign(circle.style, {
        position: 'fixed',
        pointerEvents: 'none',
        zIndex: 2147483647,
        width: '26px',
        height: '26px',
        left: event.clientX - 13 + 'px',
        top: event.clientY - 13 + 'px',
        border: '2px solid #fbbf24',
        boxShadow: '0 0 0 1px #0007',
        borderRadius: '50%',
      });
      document.body.append(circle);
      const effect = circle.animate(
        [
          { transform: 'scale(.65)', opacity: 1 },
          { transform: 'scale(1.5)', opacity: 0 },
        ],
        740,
      );
      effect.onfinish = () => circle.remove();
    };
    window.addEventListener('click', mark, true);
    return () => window.removeEventListener('click', mark, true);
  }, [since]);
  async function toggle() {
    setBusy(true);
    try {
      setSince(await window.videoflow.windowRecording(since ? 'stop' : 'start'));
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const time = [Math.floor(elapsed / 60), elapsed % 60].map((n) => String(n).padStart(2, '0')).join(':');
  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      aria-label={since ? '停止录屏' : '录制本窗口'}
      title={since ? '停止并保存本次录屏' : '录制本窗口，不含音频或其他应用'}
      className="vf-btn-ghost titlebar-no-drag h-7 gap-1 rounded-lg px-2 text-[11px]"
    >
      {since ? (
        <>
          <Square size={11} fill="var(--err)" stroke="var(--err)" />
          <span className="vf-tabular">{time}</span>
        </>
      ) : (
        <Video size={15} />
      )}
    </button>
  );
}
