import type { ThemeMode } from '../../contract';
import { create } from 'zustand';
import { applyTheme, readScramble, readTheme, writeScramble } from '../lib/theme';
import { applyDesktopView, readDesktopView } from '../lib/viewport';

export type Period = 'today' | 'week' | 'month' | 'year' | 'custom';

interface UiState {
  theme: ThemeMode;
  scramble: boolean;
  desktopView: boolean;
  period: Period;
  customFrom: string;
  customTo: string;
  quickAddOpen: boolean;
  lockReason: 'expired' | 'manual' | null;
  setTheme: (theme: ThemeMode) => void;
  setScramble: (value: boolean) => void;
  setDesktopView: (value: boolean) => void;
  setPeriod: (period: Period) => void;
  setCustomRange: (from: string, to: string) => void;
  setQuickAddOpen: (open: boolean) => void;
  setLockReason: (reason: 'expired' | 'manual' | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  theme: readTheme(),
  scramble: readScramble(),
  desktopView: readDesktopView(),
  period: 'today',
  customFrom: '',
  customTo: '',
  quickAddOpen: false,
  lockReason: null,
  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
  },
  setScramble: (value) => {
    writeScramble(value);
    set({ scramble: value });
  },
  setDesktopView: (value) => {
    applyDesktopView(value);
    set({ desktopView: value });
  },
  setPeriod: (period) => set({ period }),
  setCustomRange: (customFrom, customTo) => set({ customFrom, customTo }),
  setQuickAddOpen: (quickAddOpen) => set({ quickAddOpen }),
  setLockReason: (lockReason) => set({ lockReason }),
}));
