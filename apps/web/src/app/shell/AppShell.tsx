import type { SessionDto } from '../../contract';
import { SESSION_WARNING_MS } from '../../contract';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  Crown,
  Gamepad2,
  Home,
  Menu,
  Package,
  Plus,
  ShoppingBag,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { api, dropPrivateCache } from '../../shared/api/client';
import { cn } from '../../shared/lib/cn';
import { formatDuration } from '../../shared/lib/format';
import { useUiStore } from '../../shared/state/ui-store';
import { useKeyboardInset } from '../../shared/lib/use-keyboard-inset';
import { notifySuccess } from '../../shared/ui/notify';
import { Mark } from '../../shared/ui/states';
import { SettingsSync } from '../../features/settings/SettingsSync';
import { desktopUtilityLinks, financeLinks, gamesLinks, ordersLinks } from './nav';

export function AppShell() {
  const { t } = useTranslation();
  useKeyboardInset();
  const navigate = useNavigate();
  const session = useQuery({
    queryKey: ['session'],
    queryFn: () => api<SessionDto>('/auth/session'),
    refetchInterval: 15_000,
  });
  const quickAddOpen = useUiStore((state) => state.quickAddOpen);
  const setQuickAddOpen = useUiStore((state) => state.setQuickAddOpen);
  const expiresAt = session.data?.expiresAt ?? null;
  const [remaining, setRemaining] = useState(0);
  const fired = useRef(false);

  const lock = useCallback(
    async (reason: 'expired' | 'manual') => {
      if (reason === 'manual') notifySuccess(t('toast.locked'));
      useUiStore.getState().setLockReason(reason);
      try {
        await api('/auth/lock', { method: 'POST', auth: false });
      } catch {
        // The cookie may already be rejected.
      }
      dropPrivateCache(reason);
    },
    [t],
  );

  useEffect(() => {
    if (!expiresAt) return;
    fired.current = false;
    const tick = () => {
      const next = new Date(expiresAt).getTime() - Date.now();
      setRemaining(Math.max(0, next));
      if (next <= 0 && !fired.current) {
        fired.current = true;
        void lock('expired');
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [expiresAt, lock]);

  const warning = remaining > 0 && remaining <= SESSION_WARNING_MS;

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <SettingsSync />
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-card focus:px-3 focus:py-2"
      >
        {t('nav.main')}
      </a>
      <div className="flex min-h-dvh">
        <aside className="hidden w-64 shrink-0 flex-col border-e border-indigo-950/60 bg-[#080d19]/95 backdrop-blur-xl p-4 lg:flex">
          <div className="mb-6 flex flex-col items-center justify-center gap-2 pt-2">
            <Mark className="h-20 w-20 rounded-2xl drop-shadow-[0_0_20px_rgba(139,92,246,0.45)] border border-purple-500/30 object-contain bg-[#060919]" />
            <div className="flex flex-col items-center text-center">
              <span className="font-black text-xl tracking-wider bg-gradient-to-r from-purple-400 via-indigo-200 to-cyan-300 bg-clip-text text-transparent">
                GAMERS PAY
              </span>
              <span className="text-[10px] font-bold tracking-widest text-slate-400 uppercase mt-0.5">
                GAMES TOP-UP • CODES
              </span>
            </div>
          </div>
          <nav aria-label={t('nav.main')} className="flex flex-1 flex-col gap-1.5">
            <SideLink to="/" end icon={Home} label={t('nav.home')} />
            <SideGroup label={t('nav.orders')} icon={ShoppingBag} links={ordersLinks} />
            <SideGroup label={t('nav.games')} icon={Gamepad2} links={gamesLinks} />
            <SideGroup label={t('nav.finance')} icon={Wallet} links={financeLinks} />
            <div className="my-2 border-t border-indigo-950/60" />
            {desktopUtilityLinks.map((link) => (
              <SideLink key={link.to} {...link} label={t(link.label)} />
            ))}
          </nav>
          <div className="mt-auto pt-4 border-t border-indigo-950/60">
            <div className="rounded-2xl border border-purple-500/20 bg-gradient-to-b from-purple-950/30 to-indigo-950/10 p-3 text-center">
              <div className="flex items-center justify-center gap-1.5 text-purple-400 mb-0.5">
                <Crown className="h-4 w-4" />
                <span className="text-xs font-bold uppercase tracking-wider">GamersPay</span>
              </div>
              <p className="text-[11px] font-medium text-slate-400">Play • Top Up • Enjoy</p>
              <p className="text-[10px] text-purple-400/80 font-semibold tracking-wide mt-1">
                Fast • Safe • Trusted
              </p>
            </div>
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-20 items-center justify-between border-b border-purple-500/25 bg-[#060814]/90 px-4 lg:px-8 backdrop-blur-2xl shadow-[0_4px_25px_rgba(0,0,0,0.6)]">
            {/* Welcome block (single-owner profile, per reference design) */}
            <div className="flex min-w-0 items-center gap-2.5">
              <img
                src="/avatar.png"
                alt=""
                aria-hidden="true"
                className="h-11 w-11 lg:h-12 lg:w-12 shrink-0 rounded-full border-2 border-purple-500/70 object-cover shadow-[0_0_15px_rgba(139,92,246,0.45)]"
              />
              <div className="hidden min-w-0 flex-col min-[480px]:flex">
                <span className="text-[10px] lg:text-[11px] font-medium leading-tight text-slate-400">
                  {t('welcome.back', { defaultValue: 'Welcome Back,' })}
                </span>
                <span className="flex items-center gap-1 text-sm lg:text-base font-black leading-tight text-white">
                  <span className="truncate">Mohamed</span>
                  <Crown className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                </span>
                <span className="flex items-center gap-1.5 text-[10px] lg:text-[11px] leading-tight text-slate-400">
                  <span className="flex items-center gap-1 font-semibold text-emerald-400">
                    <span
                      className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"
                      aria-hidden="true"
                    />
                    {t('welcome.online', { defaultValue: 'Online' })}
                  </span>
                </span>
              </div>
            </div>

            {/* Center: Gamers Pay Logo & Branding */}
            <div className="flex items-center gap-3 mx-auto">
              <Mark className="h-12 w-12 lg:h-14 lg:w-14 rounded-2xl drop-shadow-[0_0_15px_rgba(139,92,246,0.4)] border border-purple-500/30 object-contain bg-[#060919]" />
              <div className="flex flex-col text-start">
                <div className="flex items-center gap-1.5">
                  <span className="font-black text-base lg:text-lg tracking-wider bg-gradient-to-r from-purple-400 via-indigo-200 to-cyan-300 bg-clip-text text-transparent">
                    GAMERS PAY
                  </span>
                </div>
                <span className="text-[9px] lg:text-[10px] font-bold tracking-widest text-slate-400/90 uppercase">
                  GAMES TOP-UP • CODES
                </span>
              </div>
            </div>

            {/* Right balance spacer */}
            <div className="w-8 sm:w-12 shrink-0" aria-hidden="true" />
          </header>
          {warning ? (
            <div className="bg-accent/20 px-4 py-2 text-center text-sm font-medium" role="status">
              {t('session.warning', { time: formatDuration(remaining) })}
            </div>
          ) : null}
          <main id="content" className="w-full min-w-0 flex-1 px-4 pb-28 pt-6 lg:px-8 lg:pb-12">
            <PageFrame />
          </main>
        </div>
      </div>
      <nav
        aria-label={t('nav.main')}
        className="fixed inset-x-0 bottom-0 z-30 border-t border-indigo-950/60 bg-[#070b17]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden"
      >
        <ul className="mx-auto grid h-16 w-full max-w-lg grid-cols-5 items-stretch">
          <li className="min-w-0">
            <NavLink to="/" end className={({ isActive }) => mobileNavClass(isActive)}>
              <Home className="h-5 w-5" aria-hidden="true" />
              {t('nav.home')}
            </NavLink>
          </li>
          <MobileGroup label={t('nav.orders')} icon={ShoppingBag} links={ordersLinks} />
          <li className="relative min-w-0">
            <button
              type="button"
              className="absolute -top-5 left-1/2 grid h-14 w-14 -translate-x-1/2 place-items-center rounded-full border-4 border-[#070b17] bg-gradient-to-br from-purple-500 to-indigo-600 text-white shadow-[0_0_22px_rgba(124,58,237,0.65)] transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-300"
              aria-label={t('quickAdd.title')}
              onClick={() => setQuickAddOpen(true)}
            >
              <Plus className="h-7 w-7" aria-hidden="true" />
            </button>
            <span className="flex h-16 items-end justify-center truncate pb-1 text-[11px] font-medium text-slate-400">
              {t('quickAdd.title')}
            </span>
          </li>
          <MobileGroup label={t('nav.finance')} icon={Wallet} links={financeLinks} align="end" />
          <li className="min-w-0">
            <NavLink to="/more" className={({ isActive }) => mobileNavClass(isActive)}>
              <Menu className="h-5 w-5" aria-hidden="true" />
              {t('nav.more')}
            </NavLink>
          </li>
        </ul>
      </nav>
      <Dialog.Root open={quickAddOpen} onOpenChange={setQuickAddOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="modal-overlay fixed inset-0 z-40 bg-black/75 backdrop-blur-sm" />
          <Dialog.Content className="modal-sheet fixed inset-x-0 bottom-0 z-50 rounded-t-3xl border border-slate-700/80 bg-[#0c1222]/95 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-[0_0_50px_rgba(0,0,0,0.8)] backdrop-blur-xl focus:outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl">
            <Dialog.Title className="mb-4 text-xl font-bold bg-gradient-to-r from-white to-slate-200 bg-clip-text text-transparent">
              {t('quickAdd.title')}
            </Dialog.Title>
            <div className="grid gap-2.5">
              <QuickItem
                icon={ShoppingBag}
                label={t('commerce.newCardSale')}
                onClick={() => navigate('/cards/new')}
              />
              <QuickItem
                icon={Zap}
                label={t('commerce.newTopUp')}
                onClick={() => navigate('/topups/new')}
              />
              <QuickItem
                icon={Package}
                label={t('quickAdd.pins')}
                onClick={() => navigate('/stock?import=1')}
              />
            </div>
            <Dialog.Close className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-700/60 bg-[#10172a] font-semibold text-slate-200 hover:bg-[#18233d] transition-colors touch-manipulation">
              <X className="h-4 w-4" aria-hidden="true" />
              {t('common.close')}
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

function PageFrame() {
  const location = useLocation();
  return (
    <div key={location.pathname} className="page-enter w-full min-w-0">
      <Outlet />
    </div>
  );
}

function SideLink({
  to,
  end,
  icon: Icon,
  label,
  compact = false,
}: {
  to: string;
  end: boolean;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  label: string;
  compact?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          'flex cursor-pointer items-center gap-3 rounded-xl text-sm font-medium touch-manipulation transition-all duration-200',
          compact ? 'h-9 px-3 text-xs' : 'h-11 px-3.5',
          isActive
            ? 'bg-gradient-to-r from-purple-600 via-indigo-600 to-purple-700 text-white shadow-[0_0_15px_rgba(147,51,234,0.4)] border border-purple-400/30 font-semibold'
            : 'text-slate-400 hover:bg-[#121a2f] hover:text-slate-200',
        )
      }
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
      {label}
    </NavLink>
  );
}

function SideGroup({
  label,
  icon: Icon,
  links,
}: {
  label: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  links: readonly {
    to: string;
    label: string;
    icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
    end: boolean;
  }[];
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const active = links.some((link) =>
    link.end ? location.pathname === link.to : location.pathname.startsWith(link.to),
  );
  const [open, setOpen] = useState(active);

  return (
    <div>
      <button
        type="button"
        className={cn(
          'flex h-11 w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium touch-manipulation transition-all duration-200',
          active
            ? 'bg-[#121a2f] text-white'
            : 'text-slate-400 hover:bg-[#121a2f] hover:text-slate-200',
        )}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
        <span className="flex-1 text-start">{label}</span>
        <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} />
      </button>
      <div
        className={cn(
          'grid overflow-hidden transition-all duration-200 ease-out',
          open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
        )}
      >
        <div className="overflow-hidden">
          <div className="ms-4 mt-1 flex flex-col gap-1 border-s border-indigo-900/60 ps-2">
            {links.map((link) => (
              <SideLink key={link.to} {...link} label={t(link.label)} compact />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function MobileGroup({
  label,
  icon: Icon,
  links,
  align = 'start',
}: {
  label: string;
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  align?: 'start' | 'end';
  links: readonly {
    to: string;
    label: string;
    icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
    end: boolean;
  }[];
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const active = links.some((link) =>
    link.end ? location.pathname === link.to : location.pathname.startsWith(link.to),
  );
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLLIElement>(null);

  // Close the upward menu on any tap outside it, on Escape, and on navigation,
  // so it never stays open covering page content.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setOpen(false), 0);
    return () => window.clearTimeout(timeout);
  }, [location.pathname]);

  return (
    <li ref={rootRef} className="relative min-w-0">
      <div
        className={cn(
          'absolute bottom-[4.25rem] z-40 max-h-[calc(100dvh_-_7rem_-_env(safe-area-inset-bottom))] w-56 max-w-[calc(100vw_-_2rem)] overflow-y-auto rounded-2xl border border-indigo-900/70 bg-[#0c1222]/[.98] p-2 shadow-[0_0_25px_rgba(0,0,0,0.55)] transition-all duration-200 ease-out',
          align === 'start' ? 'start-0' : 'end-0',
          open
            ? 'translate-y-0 opacity-100 scale-100'
            : 'pointer-events-none translate-y-1 opacity-0 scale-95',
        )}
      >
        <div className="grid gap-1">
          {links.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-start text-sm font-medium leading-tight text-slate-200 hover:bg-indigo-900/50 hover:text-white"
            >
              <link.icon className="h-4 w-4" aria-hidden="true" />
              {t(link.label)}
            </NavLink>
          ))}
        </div>
      </div>
      <button
        type="button"
        className={cn(mobileNavClass(active), 'w-[calc(100%_-_0.25rem)]')}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="flex items-center gap-0.5">
          <Icon className="h-5 w-5" aria-hidden="true" />
          <ChevronDown className={cn('h-3 w-3 transition-transform', open && 'rotate-180')} />
        </span>
        <span className="max-w-full truncate">{label}</span>
      </button>
    </li>
  );
}

function mobileNavClass(isActive: boolean) {
  return cn(
    'mx-0.5 my-1 flex h-14 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-xl px-0.5 text-[11px]! font-medium! touch-manipulation transition-all duration-200',
    isActive
      ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-[0_0_12px_rgba(147,51,234,0.4)]'
      : 'text-slate-400 hover:bg-slate-800/40 hover:text-slate-200',
  );
}

function QuickItem({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof Home;
  label: string;
  onClick: () => void;
}) {
  const setQuickAddOpen = useUiStore((state) => state.setQuickAddOpen);
  return (
    <button
      type="button"
      className="flex h-12 items-center gap-3 rounded-xl border border-slate-800 bg-[#10172a] px-3.5 text-start font-medium text-slate-200 touch-manipulation transition-all duration-200 hover:bg-[#18233d] hover:border-slate-700"
      onClick={() => {
        setQuickAddOpen(false);
        onClick();
      }}
    >
      <Icon className="h-5 w-5 text-purple-400" aria-hidden="true" />
      {label}
    </button>
  );
}
