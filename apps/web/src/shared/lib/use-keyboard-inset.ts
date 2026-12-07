import { useEffect } from 'react';

/**
 * Keeps form fields visible above the on-screen keyboard on mobile.
 *
 * - Tracks the keyboard height through `visualViewport` and exposes it as the
 *   `--keyboard-inset` CSS variable consumed by `.modal-sheet` (index.css), so
 *   bottom sheets shrink/pad by exactly the keyboard height.
 * - On focus, scrolls the field to the center of the visible area once the
 *   keyboard animation settles, so the field is never left covered.
 */
export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      root.style.setProperty('--keyboard-inset', `${Math.round(inset)}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      root.style.setProperty('--keyboard-inset', '0px');
    };
  }, []);

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || !target.matches('input, textarea, select')) return;
      window.setTimeout(() => {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 300);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);
}
