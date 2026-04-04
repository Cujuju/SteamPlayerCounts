/**
 * StatusBar.tsx — Polling status display + refresh / screenshot controls.
 */
import { type Component, createSignal, onCleanup } from 'solid-js';
import { domToPng } from 'modern-screenshot';

type ScreenshotState = 'idle' | 'capturing' | 'done' | 'error';


interface StatusBarProps {
  lastUpdated: number;
  nextPollTime: number;
  error: boolean;
  errorMessage?: string;
  onRefresh: () => void;
}

function fmtCountdown(s: number): string {
  if (s <= 0) return '0:00';
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

export const StatusBar: Component<StatusBarProps> = (props) => {
  const [now, setNow] = createSignal(Math.floor(Date.now() / 1000));
  const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
  onCleanup(() => clearInterval(timer));

  const [ssState, setSsState] = createSignal<ScreenshotState>('idle');

  // Keyboard shortcut: "s" triggers screenshot when no text input is focused
  const handleKeydown = (e: KeyboardEvent) => {
    if (e.key !== 's') return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.target as HTMLElement)?.isContentEditable) return;
    e.preventDefault();
    captureScreenshot();
  };
  document.addEventListener('keydown', handleKeydown);
  onCleanup(() => document.removeEventListener('keydown', handleKeydown));

  const countdown = () => {
    if (props.nextPollTime <= 0) return -1;
    return Math.max(0, props.nextPollTime - now());
  };

  const ago = () => {
    if (props.lastUpdated === 0) return 0;
    return Math.max(0, now() - props.lastUpdated);
  };

  const agoLabel = () => {
    const s = ago();
    if (s < 60) return `${s} second${s !== 1 ? 's' : ''} ago`;
    const m = Math.floor(s / 60);
    return `${m} minute${m !== 1 ? 's' : ''} ago`;
  };

  const captureScreenshot = async () => {
    if (ssState() === 'capturing') return;
    setSsState('capturing');
    try {
      const target = document.getElementById('root') ?? document.body;
      // Capture at devicePixelRatio — this matches the native resolution
      // of canvas elements (Lightweight Charts uses device-pixel-content-box
      // ResizeObserver, so canvases are always at DPR resolution).
      // DOM text is rendered natively at this scale by modern-screenshot.
      const dpr = window.devicePixelRatio || 1;

      // Don't pass width/height — modern-screenshot sets them as !important
      // on the clone, overriding the natural responsive CSS and causing
      // the layout to render narrower than the live page.
      const dataUrl = await domToPng(target, {
        scale: dpr * 2,
        backgroundColor: '#090c10',
        style: { overflow: 'visible', transform: 'none' },
        filter: (node: Node) => (node as HTMLElement).tagName !== 'IFRAME',
        onCloneEachNode: (cloned: Node) => {
          if (cloned instanceof HTMLElement) {
            // SVG foreignObject renders text slightly wider than regular HTML.
            // Prevent wrapping on elements that are tight on space.
            if (cloned.tagName === 'FOOTER') {
              cloned.style.setProperty('flex-wrap', 'nowrap', 'important');
              cloned.style.setProperty('white-space', 'nowrap', 'important');
              // Also force nowrap on child spans — modern-screenshot copies
              // computed white-space:normal onto children, overriding inheritance.
              for (const child of cloned.querySelectorAll('*')) {
                (child as HTMLElement).style.setProperty('white-space', 'nowrap', 'important');
              }
            }
            // Tooltip game names (table cells) — prevent "ARC Raiders" wrapping
            if (cloned.tagName === 'TABLE' && cloned.closest?.('[style*="pointer-events"]') === null) {
              // Can't use closest on detached clone — check parent styles
            }
            if (cloned.tagName === 'TD' || cloned.tagName === 'TH') {
              cloned.style.setProperty('white-space', 'nowrap', 'important');
            }
            // Prevent table overflow scrollbars
            if (cloned.classList.contains('overflow-x-auto')) {
              cloned.style.setProperty('overflow', 'hidden', 'important');
            }
          }
        },
        // Hide the scanline overlay (body::before) in the clone
        onCloneNode: (cloned: Node) => {
          if (cloned instanceof HTMLElement) {
            const style = cloned.ownerDocument.createElement('style');
            style.textContent = '*::before { background: none !important; }';
            cloned.prepend(style);
          }
        },
      });

      // Add margin by compositing onto a larger canvas
      const MARGIN = 24;
      const captureScale = dpr * 2;
      const marginPx = Math.round(MARGIN * captureScale);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = reject;
        img.src = dataUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.width + marginPx * 2;
      canvas.height = img.height + marginPx * 2;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#090c10';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, marginPx, marginPx);

      // Clipboard API requires HTTPS — fall back to download on HTTP
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('toBlob failed'))),
          'image/png',
        );
      });

      if (navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': blob }),
        ]);
      } else {
        const link = document.createElement('a');
        link.download = `steam-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
      }

      setSsState('done');
      setTimeout(() => setSsState('idle'), 2000);
    } catch (err) {
      console.error('[screenshot]', err);
      setSsState('error');
      setTimeout(() => setSsState('idle'), 2500);
    }
  };

  const ssIcon = () => {
    const s = ssState();
    if (s === 'capturing') {
      return (
        <svg viewBox="0 0 18 18" fill="none" class="w-3.5 h-3.5">
          <circle cx="9" cy="9" r="7" stroke="currentColor" stroke-width="2" stroke-dasharray="12 32"
            style={{ 'transform-origin': '9px 9px', animation: 'spin 0.8s linear infinite' }} />
        </svg>
      );
    }
    if (s === 'done') {
      return (
        <svg viewBox="0 0 18 18" fill="none" class="w-3.5 h-3.5">
          <polyline points="3.5,9.5 7.5,13.5 14.5,5.5" stroke="var(--green)" stroke-width="2.2"
            stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      );
    }
    if (s === 'error') {
      return (
        <svg viewBox="0 0 18 18" fill="none" class="w-3.5 h-3.5">
          <line x1="4.5" y1="4.5" x2="13.5" y2="13.5" stroke="var(--red)" stroke-width="2" stroke-linecap="round" />
          <line x1="13.5" y1="4.5" x2="4.5" y2="13.5" stroke="var(--red)" stroke-width="2" stroke-linecap="round" />
        </svg>
      );
    }
    return (
      <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 fill-current">
        <path d="M9 3L7.17 5H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.17L15 3H9zm3 15a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-2a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      </svg>
    );
  };

  const ssTitle = () => {
    const s = ssState();
    return s === 'capturing' ? 'Capturing...' :
           s === 'done'      ? 'Copied to clipboard!' :
           s === 'error'     ? 'Screenshot failed' :
           'Copy screenshot to clipboard';
  };

  const ssBorderColor = () => {
    const s = ssState();
    return s === 'done'  ? 'var(--green)' :
           s === 'error' ? 'var(--red)' :
           'var(--border)';
  };

  const ssColor = () => {
    const s = ssState();
    return s === 'done'  ? 'var(--green)' :
           s === 'error' ? 'var(--red)' :
           'var(--dim)';
  };

  return (
    <div class="flex items-center gap-3 flex-wrap" style={{ 'margin-bottom': '20px' }}>
      {/* Status text */}
      <div
        class="flex-1 text-[13px] font-mono tracking-[0.04em]"
        style={{ color: 'var(--dim)' }}
      >
        {props.error ? (
          <span>
            <span style={{ color: 'var(--red)' }}>&#10007;</span>{' '}
            {props.errorMessage ?? 'Fetch failed'}
          </span>
        ) : props.lastUpdated === 0 ? (
          <span>
            <span class="inline-block" style={{ animation: 'spin .8s linear infinite' }}>
              &#x27F3;
            </span>{' '}
            Fetching live data...
          </span>
        ) : countdown() >= 0 ? (
          <span>
            <span style={{ color: 'var(--green)' }}>&#10003;</span>{' '}
            Live &mdash; next refresh in{' '}
            <span style={{ color: 'var(--text)' }}>{fmtCountdown(countdown())}</span>
          </span>
        ) : (
          <span>
            <span style={{ color: 'var(--green)' }}>&#10003;</span>{' '}
            Live &mdash; last updated{' '}
            <span style={{ color: 'var(--text)' }}>{agoLabel()}</span>
          </span>
        )}
      </div>

      {/* Screenshot button */}
      <button
        class="flex items-center justify-center h-[26px] w-[32px] rounded cursor-pointer transition-colors duration-150"
        style={{
          background: 'none',
          border: `1px solid ${ssBorderColor()}`,
          color: ssColor(),
          cursor: ssState() === 'capturing' ? 'wait' : 'pointer',
        }}
        onMouseEnter={(e) => {
          if (ssState() === 'idle') {
            e.currentTarget.style.borderColor = 'var(--cyan)';
            e.currentTarget.style.color = 'var(--cyan)';
          }
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.borderColor = ssBorderColor();
          e.currentTarget.style.color = ssColor();
        }}
        title={ssTitle()}
        onClick={captureScreenshot}
      >
        {ssIcon()}
      </button>

      {/* Refresh button */}
      <button
        class="rounded text-[13px] font-mono tracking-[0.04em] px-2.5 py-0.5 cursor-pointer transition-colors duration-150"
        style={{
          background: 'none',
          border: '1px solid var(--border)',
          color: 'var(--dim)',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.borderColor = 'var(--cyan)';
          e.currentTarget.style.color = 'var(--cyan)';
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.borderColor = 'var(--border)';
          e.currentTarget.style.color = 'var(--dim)';
        }}
        onClick={() => props.onRefresh()}
      >
        &#x27F3; Refresh
      </button>
    </div>
  );
};
