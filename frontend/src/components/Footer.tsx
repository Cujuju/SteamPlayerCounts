/**
 * Footer.tsx — Dashboard footer with source attribution.
 */
import type { Component } from 'solid-js';

export const Footer: Component = () => {
  return (
    <footer
      class="flex justify-between items-center text-[11px] tracking-[0.04em] px-0.5 gap-3 flex-wrap mt-auto pt-4"
      style={{ color: 'var(--dim)' }}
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
        &middot; Auto-refresh every 60 s
      </span>
    </footer>
  );
};
