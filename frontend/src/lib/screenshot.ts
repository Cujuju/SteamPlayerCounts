/**
 * screenshot.ts — Page screenshot capture and save/download.
 *
 * Uses modern-screenshot (domToPng) to capture #root at native DPR * 2,
 * composites with margin, and saves to clipboard (HTTPS) or downloads (HTTP).
 */
import { domToPng } from 'modern-screenshot';

/** Background color matching the app theme. */
const BG_COLOR = '#090c10';

/** Padding (CSS px) added around the captured content. */
const MARGIN_PX = 24;

/**
 * Capture the page as a PNG and copy to clipboard or download.
 *
 * @param target  The DOM element to capture (typically #root).
 * @returns       Resolves when the screenshot is saved/downloaded.
 */
export async function captureAndSave(target: HTMLElement): Promise<void> {
  const dpr = window.devicePixelRatio || 1;
  const captureScale = dpr * 2;

  // Capture the element — don't pass width/height (modern-screenshot
  // applies them as !important, overriding responsive CSS).
  const dataUrl = await domToPng(target, {
    scale: captureScale,
    backgroundColor: BG_COLOR,
    style: { overflow: 'visible', transform: 'none' },
    filter: (node: Node) => {
      if (!(node instanceof HTMLElement)) return true;
      return node.tagName !== 'IFRAME';
    },
    // Fix clone rendering differences: SVG foreignObject renders text
    // slightly wider than regular HTML, causing wrapping that doesn't
    // occur on the live page.
    onCloneEachNode: (cloned: Node) => {
      if (!(cloned instanceof HTMLElement)) return;
      // Prevent footer text wrapping (needs !important to override
      // Tailwind flex-wrap class copied to clone + child spans)
      if (cloned.tagName === 'FOOTER') {
        cloned.style.setProperty('flex-wrap', 'nowrap', 'important');
        cloned.style.setProperty('white-space', 'nowrap', 'important');
        for (const child of cloned.querySelectorAll('*')) {
          (child as HTMLElement).style.setProperty('white-space', 'nowrap', 'important');
        }
      }
      // Prevent table cell text wrapping
      if (cloned.tagName === 'TD' || cloned.tagName === 'TH') {
        cloned.style.setProperty('white-space', 'nowrap', 'important');
      }
      // Prevent table overflow scrollbars
      if (cloned.classList.contains('overflow-x-auto')) {
        cloned.style.setProperty('overflow', 'hidden', 'important');
      }
    },
    // Fix the root clone after modern-screenshot applies width/height !important.
    // The library always reads getBoundingClientRect and forces the dimensions,
    // which can break responsive layout. Also hides the scanline overlay.
    onCloneNode: (cloned: Node) => {
      if (cloned instanceof HTMLElement) {
        // Override the forced pixel width/height that modern-screenshot
        // applies with !important. Use 100% to fill the foreignObject
        // naturally instead of a hard pixel value.
        cloned.style.setProperty('width', '100%', 'important');
        cloned.style.setProperty('height', 'auto', 'important');

        // Hide scanline overlay (body::before)
        const style = cloned.ownerDocument.createElement('style');
        style.textContent = '*::before { background: none !important; }';
        cloned.prepend(style);
      }
    },
  });

  // Add margin by compositing onto a larger canvas
  const marginPx = Math.round(MARGIN_PX * captureScale);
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
  ctx.fillStyle = BG_COLOR;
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
}
