import type { ThemeMode } from '../../contract';

export function readTheme(): ThemeMode {
  return 'dark';
}

export function applyTheme(_theme?: ThemeMode): void {
  document.documentElement.classList.add('dark');
  document.documentElement.style.colorScheme = 'dark';
  localStorage.setItem('mt.theme', 'dark');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', '#060814');
}

export function readScramble(): boolean {
  return localStorage.getItem('mt.scramble') === '1';
}

export function writeScramble(value: boolean): void {
  localStorage.setItem('mt.scramble', value ? '1' : '0');
}
