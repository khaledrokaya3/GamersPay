const DESKTOP_VIEWPORT = 'width=800, initial-scale=1, viewport-fit=cover';
const MOBILE_VIEWPORT = 'width=device-width, initial-scale=1, viewport-fit=cover';

export function readDesktopView(): boolean {
  return localStorage.getItem('mt.desktopView') === '1';
}

export function applyDesktopView(enabled: boolean): void {
  const viewport = document.querySelector('meta[name="viewport"]');
  if (!viewport) return;
  viewport.setAttribute('content', enabled ? DESKTOP_VIEWPORT : MOBILE_VIEWPORT);
  localStorage.setItem('mt.desktopView', enabled ? '1' : '0');
}
