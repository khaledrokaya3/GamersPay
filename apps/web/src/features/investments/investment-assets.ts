import type { InvestmentKind } from '../../contract/investments';

export interface InvestmentAssetMetadata {
  key: InvestmentKind | 'hero_wallet';
  nameAr: string;
  nameEn: string;
  img: string;
  glowColor: string;
  donutColor: string;
  accentBorder: string;
}

export const INVESTMENT_ASSETS: Record<InvestmentKind | 'hero_wallet', InvestmentAssetMetadata> = {
  hero_wallet: {
    key: 'hero_wallet',
    nameAr: 'محفظة الاستثمار',
    nameEn: 'Investment Portfolio',
    img: '/investments/hero_wallet_3d.png',
    glowColor: '#8b5cf6',
    donutColor: '#8b5cf6',
    accentBorder: 'border-purple-500/40',
  },
  direct_stocks: {
    key: 'direct_stocks',
    nameAr: 'الأسهم المباشرة',
    nameEn: 'Direct Stocks',
    img: '/investments/stocks_blue_3d.jpg',
    glowColor: '#38bdf8',
    donutColor: '#38bdf8',
    accentBorder: 'border-cyan-500/40',
  },
  clouds: {
    key: 'clouds',
    nameAr: 'كلاودز',
    nameEn: 'Clouds',
    img: '/investments/cloud_servers_3d.jpg',
    glowColor: '#8b5cf6',
    donutColor: '#8b5cf6',
    accentBorder: 'border-purple-500/40',
  },
  gold_funds: {
    key: 'gold_funds',
    nameAr: 'صناديق الذهب',
    nameEn: 'Gold Funds',
    img: '/investments/gold_bullion_3d.jpg',
    glowColor: '#f59e0b',
    donutColor: '#f59e0b',
    accentBorder: 'border-amber-500/40',
  },
  equity_funds: {
    key: 'equity_funds',
    nameAr: 'صناديق الأسهم',
    nameEn: 'Equity Funds',
    img: '/investments/funds_green_3d.jpg',
    glowColor: '#22c55e',
    donutColor: '#22c55e',
    accentBorder: 'border-emerald-500/40',
  },
};
