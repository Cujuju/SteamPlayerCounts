/**
 * StatusBar.tsx — Polling status display + refresh / screenshot controls.
 */
import { type Component, createSignal, onCleanup } from 'solid-js';
import { toPng } from 'html-to-image';

type ScreenshotState = 'idle' | 'capturing' | 'done' | 'error';

/**
 * Build @font-face CSS with embedded base64 font data for screenshot use.
 * html-to-image can't access cross-origin Google Fonts, so we fetch the
 * font files and encode them inline at capture time.
 */
let cachedFontCSS: string | null = null;
async function getFontEmbedCSS(): Promise<string> {
  if (cachedFontCSS) return cachedFontCSS;

  // Fetch the Google Fonts CSS (request woff2 via user-agent hint)
  const cssUrl = 'https://fonts.googleapis.com/css2?family=Share+Tech+Mono&family=Rajdhani:wght@400;600;700&display=swap';
  const cssResp = await fetch(cssUrl);
  let css = await cssResp.text();

  // Find all url() references and replace with base64 data URIs
  const urlRegex = /url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g;
  const matches = [...css.matchAll(urlRegex)];
  for (const match of matches) {
    try {
      const fontResp = await fetch(match[1]);
      const buf = await fontResp.arrayBuffer();
      const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
      const mime = match[1].includes('.woff2') ? 'font/woff2' : 'font/woff';
      css = css.replace(match[0], `url(data:${mime};base64,${b64})`);
    } catch {
      // If a font file fails, leave the original URL
    }
  }

  cachedFontCSS = css;
  return css;
}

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

      // Embed Google Fonts as base64 so html-to-image can render them
      const fontCSS = await getFontEmbedCSS();

      // html-to-image uses SVG foreignObject — the browser handles all CSS
      // natively, so modern functions like color-mix() work out of the box.
      // To capture <canvas> elements (the chart), we temporarily replace
      // them with <img> tags containing their rasterized content.
      // Replace <canvas> elements with <img> tags containing their rasterized
      // content. Copy the full computed style so positioning is preserved.
      const canvasSwaps: { canvas: HTMLCanvasElement; img: HTMLImageElement; parent: Node }[] = [];
      for (const cvs of target.querySelectorAll('canvas')) {
        const canvas = cvs as HTMLCanvasElement;
        const img = document.createElement('img');
        try {
          img.src = canvas.toDataURL('image/png');
        } catch {
          continue;
        }
        // Preserve exact positioning, size, and layout from the original canvas
        const cs = getComputedStyle(canvas);
        img.style.cssText = cs.cssText;
        img.style.width = cs.width;
        img.style.height = cs.height;
        canvas.parentNode!.replaceChild(img, canvas);
        canvasSwaps.push({ canvas, img, parent: img.parentNode! });
      }

      // Hide scrollbars during capture
      const scrollEls: { el: HTMLElement; overflow: string }[] = [];
      for (const el of target.querySelectorAll('*')) {
        const htmlEl = el as HTMLElement;
        const cs = getComputedStyle(htmlEl);
        if (cs.overflow === 'auto' || cs.overflow === 'scroll' ||
            cs.overflowX === 'auto' || cs.overflowX === 'scroll') {
          scrollEls.push({ el: htmlEl, overflow: htmlEl.style.overflow });
          htmlEl.style.overflow = 'hidden';
        }
      }

      // Add padding around content so the screenshot isn't clipped to edges
      const MARGIN = 24;
      target.style.padding = `${MARGIN}px`;

      try {
        const dataUrl = await toPng(target, {
          pixelRatio: 2,
          backgroundColor: '#090c10',
          cacheBust: false,
          fontEmbedCSS: fontCSS,
          filter: (node: HTMLElement) => node.tagName !== 'IFRAME',
        });

        // Clipboard API requires HTTPS — fall back to download on HTTP
        if (navigator.clipboard?.write) {
          const res = await fetch(dataUrl);
          const blob = await res.blob();
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': blob }),
          ]);
        } else {
          // Trigger a file download instead
          const link = document.createElement('a');
          link.download = `steam-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.png`;
          link.href = dataUrl;
          link.click();
        }
      } finally {
        // Restore original padding and scrollbars
        target.style.padding = '';
        for (const { el, overflow } of scrollEls) {
          el.style.overflow = overflow;
        }
        // Restore original canvas elements
        for (const { canvas, img, parent } of canvasSwaps) {
          parent.replaceChild(canvas, img);
        }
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
