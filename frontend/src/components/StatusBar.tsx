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

    // Track all DOM mutations so we can restore them in one place
    const restoreFns: (() => void)[] = [];

    try {
      const target = document.getElementById('root') ?? document.body;

      // --- 1. Embed Google Fonts as base64 ---
      // html-to-image serializes DOM into SVG foreignObject. Cross-origin
      // fonts from Google CDN aren't accessible, so we fetch + base64 them.
      const fontCSS = await getFontEmbedCSS();

      // --- 2. Replace <canvas> with <img> ---
      // html-to-image clones the DOM, but cloned canvases lose their drawn
      // content. We rasterize each canvas to a PNG data URL and swap in an
      // <img> with only the essential positioning attributes copied.
      for (const canvas of target.querySelectorAll('canvas')) {
        const cvs = canvas as HTMLCanvasElement;
        let dataUrl: string;
        try {
          dataUrl = cvs.toDataURL('image/png');
        } catch {
          continue; // tainted canvas — skip
        }

        const img = document.createElement('img');
        img.src = dataUrl;

        // Copy only the attributes that matter for layout — NOT cssText
        // which dumps 300+ properties and breaks rendering.
        const rect = cvs.getBoundingClientRect();
        const cs = getComputedStyle(cvs);
        img.style.position = cs.position;
        img.style.left = cs.left;
        img.style.top = cs.top;
        img.style.width = `${rect.width}px`;
        img.style.height = `${rect.height}px`;
        img.style.display = 'block';

        const parent = cvs.parentNode!;
        parent.replaceChild(img, cvs);
        restoreFns.push(() => parent.replaceChild(cvs, img));
      }

      // --- 3. Hide scrollbars ---
      // Target specific containers that use overflow-x: auto (the data table).
      for (const el of target.querySelectorAll('.overflow-x-auto')) {
        const htmlEl = el as HTMLElement;
        const prev = htmlEl.style.overflowX;
        htmlEl.style.overflowX = 'hidden';
        restoreFns.push(() => { htmlEl.style.overflowX = prev; });
      }

      // --- 4. Add margin ---
      // Temporarily wrap content with padding so the screenshot has breathing room.
      const prevPad = target.style.padding;
      target.style.padding = '24px';
      restoreFns.push(() => { target.style.padding = prevPad; });

      // --- 5. Capture ---
      const dataUrl = await toPng(target, {
        pixelRatio: 2,
        backgroundColor: '#090c10',
        cacheBust: false,
        fontEmbedCSS: fontCSS,
        filter: (node: HTMLElement) => node.tagName !== 'IFRAME',
      });

      // --- 6. Save result ---
      if (navigator.clipboard?.write) {
        const res = await fetch(dataUrl);
        const blob = await res.blob();
        await navigator.clipboard.write([
          new ClipboardItem({ 'image/png': blob }),
        ]);
      } else {
        const link = document.createElement('a');
        link.download = `steam-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.png`;
        link.href = dataUrl;
        link.click();
      }

      setSsState('done');
      setTimeout(() => setSsState('idle'), 2000);
    } catch (err) {
      console.error('[screenshot]', err);
      setSsState('error');
      setTimeout(() => setSsState('idle'), 2500);
    } finally {
      // Restore ALL DOM mutations in reverse order
      for (let i = restoreFns.length - 1; i >= 0; i--) {
        restoreFns[i]();
      }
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
