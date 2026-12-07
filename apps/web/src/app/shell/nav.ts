import {
  Bot,
  Coins,
  Gamepad2,
  Package,
  Receipt,
  Settings,
  ShieldCheck,
  ShoppingBag,
  TrendingUp,
  Users,
  Zap,
} from 'lucide-react';
import { createElement } from 'react';
import { CurrencyIcon } from '../../shared/ui/currency-icon';

const HuaweiIcon = () => createElement(CurrencyIcon, { currency: 'HUAWEI', className: 'h-6 w-6' });
const YuanIcon = () => createElement(CurrencyIcon, { currency: 'CNY', className: 'h-6 w-6' });
const EgpIcon = () => createElement(CurrencyIcon, { currency: 'EGP', className: 'h-6 w-6' });

export const ordersLinks = [
  { to: '/topups', label: 'nav.topUps', icon: Zap, end: false },
  { to: '/cards', label: 'nav.cards', icon: ShoppingBag, end: false },
] as const;

export const gamesLinks = [
  { to: '/catalog', label: 'nav.manageGames', icon: Gamepad2, end: true },
  { to: '/stock', label: 'nav.manageStock', icon: Package, end: false },
] as const;

export const financeLinks = [
  { to: '/finance', label: 'nav.manageTransactions', icon: Receipt, end: true },
  { to: '/investments', label: 'investments.title', icon: TrendingUp, end: false },
  { to: '/wallets/huawei', label: 'nav.huaweiWallet', icon: HuaweiIcon, end: false },
  { to: '/wallets/yuan', label: 'nav.yuanWallet', icon: YuanIcon, end: false },
  { to: '/exchange', label: 'nav.egpExchange', icon: EgpIcon, end: true },
  { to: '/capital', label: 'capital.title', icon: Coins, end: false },
] as const;

export const desktopUtilityLinks = [
  { to: '/accounts', label: 'managedAccounts.title', icon: ShieldCheck, end: false },
  { to: '/bot', label: 'bot.title', icon: Bot, end: false },
  { to: '/contacts', label: 'more.contacts', icon: Users, end: false },
  { to: '/settings', label: 'more.settings', icon: Settings, end: true },
] as const;

export const moreLinks = [
  { to: '/accounts', label: 'managedAccounts.title', icon: ShieldCheck },
  { to: '/catalog', label: 'nav.manageGames', icon: Gamepad2 },
  { to: '/stock', label: 'nav.manageStock', icon: Package },
  { to: '/bot', label: 'bot.title', icon: Bot },
  { to: '/contacts', label: 'more.contacts', icon: Users },
  { to: '/settings', label: 'more.settings', icon: Settings },
];
