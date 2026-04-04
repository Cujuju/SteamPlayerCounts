/**
 * Footer.tsx — Dashboard footer with source attribution.
 */
import type { Component } from 'solid-js';

export const Footer: Component = () => {
  return (
    <footer
      class="flex justify-between items-center text-[11px] tracking-[0.04em] gap-3 flex-wrap"
      style={{ color: 'var(--dim)', padding: '0 2px' }}
    >
      <span>
        Source:{' '}
        <a
          href="https://api.steampowered.com"
          target="_blank"
          rel="noopener noreferrer"
          class="no-underline transition-colors duration-150 hover:!text-[var(--cyan)]"
          style={{ color: 'var(--dim)' }}
        >
          api.steampowered.com
        </a>{' '}
        &middot; Refresh synced to Steam Expires header
      </span>
      <span style={{ color: 'var(--border)' }}>v{__APP_VERSION__}</span>
    </footer>
  );
};
