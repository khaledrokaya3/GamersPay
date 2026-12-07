import type { InvestmentDto } from '../../contract/investments';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { investmentAmount, investmentDate } from './investment-form';
import { formatAmount } from '../../shared/lib/format';
import { ArrowUpRight, Clock } from 'lucide-react';
import { INVESTMENT_ASSETS } from './investment-assets';

export function InvestmentCard({
  investment,
  detail = false,
}: {
  investment: InvestmentDto;
  detail?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const kind = investment.kind;
  const isClouds = kind === 'clouds';
  const isGold = kind === 'gold_funds';
  const isEquity = kind === 'equity_funds';

  // Theme styling based on kind
  const borderGlowClass = isGold
    ? 'border-amber-500/35 hover:border-amber-400/70 hover:shadow-[0_0_30px_rgba(245,158,11,0.25)]'
    : isEquity
      ? 'border-emerald-500/35 hover:border-emerald-400/70 hover:shadow-[0_0_30px_rgba(34,197,94,0.25)]'
      : isClouds
        ? 'border-purple-500/35 hover:border-purple-400/70 hover:shadow-[0_0_30px_rgba(139,92,246,0.25)]'
        : 'border-cyan-500/35 hover:border-cyan-400/70 hover:shadow-[0_0_30px_rgba(56,189,248,0.25)]';

  const badgeClass = isGold
    ? 'border-amber-400/30 bg-amber-500/15 text-amber-300 shadow-[0_0_10px_rgba(245,158,11,0.2)]'
    : isEquity
      ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-300 shadow-[0_0_10px_rgba(34,197,94,0.2)]'
      : isClouds
        ? 'border-purple-400/30 bg-purple-500/15 text-purple-300 shadow-[0_0_10px_rgba(139,92,246,0.2)]'
        : 'border-cyan-400/30 bg-cyan-500/15 text-cyan-300 shadow-[0_0_10px_rgba(56,189,248,0.2)]';

  const asset = INVESTMENT_ASSETS[kind] ?? INVESTMENT_ASSETS.direct_stocks;

  const values = [
    {
      key: 'principal',
      dot: isGold
        ? 'bg-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.8)]'
        : isEquity
          ? 'bg-emerald-400 shadow-[0_0_8px_rgba(34,197,94,0.8)]'
          : isClouds
            ? 'bg-purple-500 shadow-[0_0_8px_rgba(168,85,247,0.8)]'
            : 'bg-cyan-400 shadow-[0_0_8px_rgba(56,189,248,0.8)]',
      text: 'text-white font-extrabold text-base',
      value: investment.principal,
    },
    {
      key: 'balance',
      dot: 'bg-[#00e676] shadow-[0_0_8px_rgba(0,230,118,0.8)]',
      text: 'text-[#00e676] font-black text-lg sm:text-xl',
      value: investment.balance,
    },
    {
      key: 'creditedProfit',
      dot: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]',
      text: 'text-emerald-300 font-bold text-base',
      value: investment.creditedProfit,
    },
    {
      key: 'heldProfit',
      dot: 'bg-[#ffb703] shadow-[0_0_8px_rgba(255,183,3,0.8)]',
      text: 'text-[#ffb703] font-bold text-base',
      value: investment.pendingProfit,
    },
    {
      key: 'realizedProfit',
      dot: 'bg-[#00d2ff] shadow-[0_0_8px_rgba(0,210,255,0.8)]',
      text: 'text-[#00d2ff] font-bold text-base',
      value: investment.realizedProfit,
    },
  ] as const;

  return (
    <article
      className={`min-w-0 space-y-4 rounded-3xl border bg-gradient-to-br from-[#0c1833]/95 via-[#0a1329]/90 to-[#070e20]/95 p-6 backdrop-blur-md shadow-[0_8px_30px_rgba(0,0,0,0.5)] transition-all duration-300 ${borderGlowClass}`}
    >
      {/* Title & Status Badge Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800/70 pb-3.5">
        <div className="flex items-center gap-3.5">
          <img
            src={asset.img}
            alt={asset.nameAr}
            className="h-14 w-14 rounded-2xl object-cover shadow-[0_4px_16px_rgba(0,0,0,0.4)]"
            loading="lazy"
          />
          <div>
            <h2 className="break-words text-lg font-black text-white drop-shadow-[0_0_10px_rgba(255,255,255,0.2)]">
              {detail ? (
                investment.name
              ) : (
                <Link
                  className="transition-colors hover:text-cyan-300 drop-shadow-[0_0_10px_rgba(0,210,255,0.25)]"
                  to={`/investments/${investment.id}`}
                >
                  {investment.name}
                </Link>
              )}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-0.5 text-xs font-bold tracking-wide ${badgeClass}`}
              >
                {t(`investments.kind.${investment.kind}`)} · {investment.currency}
              </span>

              {/* Kind-specific micro badges */}
              {investment.karat ? (
                <span className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-xs font-bold text-amber-300">
                  {t('investments.gold.karatUnit', { karat: investment.karat })}
                </span>
              ) : null}
              {investment.typeMode ? (
                <span className="rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-xs font-semibold text-slate-300">
                  {t(`investments.gold.${investment.typeMode}`)}
                </span>
              ) : null}
              {investment.fundKind ? (
                <span className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-bold text-emerald-300">
                  {t(`investments.equity.${investment.fundKind}`)}
                </span>
              ) : null}
            </div>
          </div>
        </div>

        <span
          className={`rounded-full px-3.5 py-1 text-xs font-bold tracking-wide transition-all ${
            investment.status === 'Active'
              ? 'border border-emerald-500/40 bg-emerald-500/15 text-[#00e676] shadow-[0_0_12px_rgba(0,230,118,0.25)]'
              : investment.status === 'Completed'
                ? 'border border-purple-500/40 bg-purple-500/20 text-purple-300 shadow-[0_0_12px_rgba(139,92,246,0.3)]'
                : 'border border-slate-700 bg-slate-800/80 text-slate-400 font-semibold'
          }`}
        >
          {t(`investments.status.${investment.status}`)}
        </span>
      </div>

      {/* Metrics Grid with Glowing Bullets */}
      <dl className="grid gap-2.5 sm:grid-cols-2">
        {values.map(({ key, dot, text, value }) => (
          <div
            key={key}
            className="rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3.5 transition-all hover:border-slate-700 hover:bg-[#0a1630]/90"
          >
            <dt className="flex items-center gap-2 text-xs font-semibold text-slate-300">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
              <span>{t(`investments.${key}`)}</span>
            </dt>
            <dd className={`mt-1.5 break-words tabular-nums ${text}`} dir="auto">
              {investmentAmount(value, i18n.language)}{' '}
              <span className="text-xs font-bold text-indigo-300">{investment.currency}</span>
            </dd>
          </div>
        ))}

        {/* Kind-specific quantitative metrics */}
        {investment.weightGrams ? (
          <div className="rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3.5 transition-all hover:border-slate-700 hover:bg-[#0a1630]/90">
            <dt className="flex items-center gap-2 text-xs font-semibold text-slate-300">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.8)]" />
              <span>{t('investments.gold.weightGrams')}</span>
            </dt>
            <dd className="mt-1.5 break-words font-extrabold text-amber-300 text-base tabular-nums">
              {investmentAmount(investment.weightGrams, i18n.language)} g
            </dd>
          </div>
        ) : null}

        {investment.unitsCount ? (
          <div className="rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3.5 transition-all hover:border-slate-700 hover:bg-[#0a1630]/90">
            <dt className="flex items-center gap-2 text-xs font-semibold text-slate-300">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(34,197,94,0.8)]" />
              <span>{t('investments.equity.unitsCount')}</span>
            </dt>
            <dd className="mt-1.5 break-words font-extrabold text-emerald-300 text-base tabular-nums">
              {investmentAmount(investment.unitsCount, i18n.language)}
            </dd>
          </div>
        ) : null}

        {investment.unitPrice ? (
          <div className="rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3.5 transition-all hover:border-slate-700 hover:bg-[#0a1630]/90">
            <dt className="flex items-center gap-2 text-xs font-semibold text-slate-300">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(34,197,94,0.8)]" />
              <span>{t('investments.equity.unitPrice')}</span>
            </dt>
            <dd className="mt-1.5 break-words font-extrabold text-white text-base tabular-nums">
              {investmentAmount(investment.unitPrice, i18n.language)} EGP
            </dd>
          </div>
        ) : null}

        {investment.earningCap ? (
          <div className="rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3.5 transition-all hover:border-slate-700 hover:bg-[#0a1630]/90">
            <dt className="flex items-center gap-2 text-xs font-semibold text-slate-300">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-purple-400 shadow-[0_0_8px_rgba(139,92,246,0.8)]" />
              <span>{t('investments.clouds.earningCap')}</span>
            </dt>
            <dd className="mt-1.5 break-words font-extrabold text-purple-300 text-base tabular-nums">
              {investmentAmount(investment.earningCap, i18n.language)} EGP
            </dd>
          </div>
        ) : null}

        {investment.quantity ? (
          <div className="rounded-2xl border border-slate-800/80 bg-[#081226]/80 p-3.5 transition-all hover:border-slate-700 hover:bg-[#0a1630]/90">
            <dt className="flex items-center gap-2 text-xs font-semibold text-slate-300">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(0,210,255,0.8)]"
                aria-hidden="true"
              />
              <span>{t('investments.quantity')}</span>
            </dt>
            <dd className="mt-1.5 break-words font-extrabold text-white text-base tabular-nums">
              {investmentAmount(investment.quantity, i18n.language)}
            </dd>
          </div>
        ) : null}
      </dl>

      {/* Schedule Summary Banner */}
      {investment.schedule ? (
        <p className="rounded-2xl border border-purple-500/30 bg-purple-950/25 p-3.5 text-xs sm:text-sm font-semibold text-purple-200 shadow-sm leading-relaxed">
          {t('investments.rateSummary', {
            rate: formatAmount(investment.schedule.percentage, i18n.language, 12),
            period: t(`investments.frequency.${investment.schedule.frequency}`),
            time: investment.schedule.paymentTime,
          })}
        </p>
      ) : null}

      {investment.schedule?.frequency === 'daily' ? (
        <p className="text-xs font-semibold text-slate-300">
          <span className="text-slate-400">{t('investments.releaseDays')}: </span>
          <span className="text-slate-200">
            {investment.schedule.weekdays
              .map((day) =>
                new Intl.DateTimeFormat(i18n.language, {
                  weekday: 'short',
                  timeZone: 'UTC',
                }).format(new Date(Date.UTC(2026, 0, 4 + day))),
              )
              .join(' · ')}
          </span>
        </p>
      ) : null}

      {/* Footer Info & Details Action */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <p className="flex items-center gap-2 rounded-xl border border-slate-800/80 bg-[#080f22]/70 px-3.5 py-2 text-xs text-slate-300 shadow-inner">
          <Clock className="h-3.5 w-3.5 text-slate-400" />
          <span className="text-slate-400">{t('investments.nextDue')} </span>
          <span className="font-bold text-white">
            {investmentDate(investment.nextDueAt, i18n.language)}
          </span>{' '}
          · {t('investments.cairo')}
        </p>

        {!detail ? (
          <Link
            to={`/investments/${investment.id}`}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/90 px-3.5 py-2 text-xs font-bold text-slate-200 shadow-sm transition-all hover:border-cyan-400 hover:text-white hover:shadow-[0_0_15px_rgba(0,210,255,0.25)] active:scale-[0.98]"
          >
            <span>{t('investments.name')}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        ) : null}
      </div>

      {investment.processingError ? (
        <p
          role="alert"
          className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-sm font-semibold text-amber-200 shadow-[0_0_15px_rgba(245,158,11,0.15)]"
        >
          {t('investments.processingError')}
        </p>
      ) : null}
    </article>
  );
}
