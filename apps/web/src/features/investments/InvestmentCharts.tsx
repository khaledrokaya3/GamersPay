import { useId } from 'react';

export interface DonutSlice {
  label: string;
  percentage: number;
  color: string;
}

export interface PortfolioDonutProps {
  slices?: DonutSlice[];
  totalAmount?: string;
  totalBalanceFormatted?: string;
  cloudsPct?: number;
  goldPct?: number;
  fundsPct?: number;
  stocksPct?: number;
  currency?: string;
  size?: number;
}

export function PortfolioDonut({
  slices,
  totalAmount,
  totalBalanceFormatted,
  cloudsPct = 35,
  goldPct = 20,
  fundsPct = 25,
  stocksPct = 20,
  currency = 'EGP',
  size = 170,
}: PortfolioDonutProps) {
  const displayTotal = totalAmount || totalBalanceFormatted || '0.00';
  const radius = 62;
  const strokeWidth = 22;
  const circumference = 2 * Math.PI * radius;

  // In clockwise order matching reference: Clouds (purple), Gold (gold), Funds (green), Stocks (blue)
  const effectiveSlices: DonutSlice[] = slices ?? [
    { label: 'كلاودز', percentage: cloudsPct, color: '#8b5cf6' },
    { label: 'صناديق الذهب', percentage: goldPct, color: '#f59e0b' },
    { label: 'صناديق الأسهم', percentage: fundsPct, color: '#22c55e' },
    { label: 'الأسهم المباشرة', percentage: stocksPct, color: '#38bdf8' },
  ];

  return (
    <div className="flex flex-col sm:flex-row items-center justify-between gap-6">
      {/* Donut SVG with Center Balance */}
      <div
        className="relative flex shrink-0 items-center justify-center"
        style={{ width: size, height: size }}
      >
        <svg width={size} height={size} viewBox="0 0 160 160" className="-rotate-90 transform">
          {/* Track background */}
          <circle
            cx="80"
            cy="80"
            r={radius}
            fill="none"
            stroke="rgba(30, 41, 59, 0.4)"
            strokeWidth={strokeWidth}
          />

          {effectiveSlices.map((slice, index) => {
            const pct = Math.max(0, slice.percentage);
            const priorPercent = effectiveSlices
              .slice(0, index)
              .reduce((sum, s) => sum + Math.max(0, s.percentage), 0);
            const strokeDasharray = `${(pct / 100) * circumference} ${circumference}`;
            const strokeDashoffset = -((priorPercent / 100) * circumference);

            return (
              <circle
                key={index}
                cx="80"
                cy="80"
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth={strokeWidth}
                strokeDasharray={strokeDasharray}
                strokeDashoffset={strokeDashoffset}
                strokeLinecap="round"
                className="transition-all duration-700 ease-out"
                style={{
                  filter: `drop-shadow(0 0 6px ${slice.color}66)`,
                }}
              />
            );
          })}
        </svg>

        {/* Center Display */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center px-2">
          <span className="text-xs sm:text-sm font-black tracking-tight text-white tabular-nums drop-shadow-[0_0_8px_rgba(255,255,255,0.3)]">
            {displayTotal}
          </span>
          <span className="text-[10px] font-bold text-slate-400">{currency}</span>
        </div>
      </div>

      {/* Legend on the side */}
      <div className="w-full space-y-2.5">
        {effectiveSlices.map((slice) => (
          <div key={slice.label} className="flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <span
                className="h-2.5 w-2.5 rounded-full shrink-0"
                style={{
                  backgroundColor: slice.color,
                  boxShadow: `0 0 8px ${slice.color}`,
                }}
              />
              <span className="font-semibold text-slate-300">{slice.label}</span>
            </div>
            <span className="font-black text-white tabular-nums">{slice.percentage}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const WAVE_DOTS = [
  [15, 135],
  [48, 125],
  [85, 100],
  [128, 112],
  [172, 95],
  [218, 62],
  [268, 78],
  [318, 54],
  [362, 65],
  [405, 42],
  [438, 35],
] as const;

const WAVE_PATH =
  'M 15,135 C 20.5,133.3 36.3,130.8 48,125 C 59.7,119.2 71.7,102.2 85,100 C 98.3,97.8 113.5,112.8 128,112 C 142.5,111.2 157.0,103.3 172,95 C 187.0,86.7 202.0,64.8 218,62 C 234.0,59.2 251.3,79.3 268,78 C 284.7,76.7 302.3,56.2 318,54 C 333.7,51.8 347.5,67.0 362,65 C 376.5,63.0 392.3,47.0 405,42 C 417.7,37.0 432.5,36.2 438,35';

export function NeonSparkline({ className = '' }: { className?: string }) {
  const lineGradId = useId();
  const areaGradId = useId();

  return (
    <svg
      className={`pointer-events-none select-none ${className}`}
      viewBox="0 0 450 145"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={lineGradId} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#7c3aed" stopOpacity="0.75" />
          <stop offset="35%" stopColor="#6366f1" stopOpacity="0.85" />
          <stop offset="70%" stopColor="#38bdf8" stopOpacity="1" />
          <stop offset="100%" stopColor="#00d2ff" stopOpacity="1" />
        </linearGradient>
        <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6366f1" stopOpacity="0.38" />
          <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#0a0f2d" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* Area gradient under the wave matching reference */}
      <path d={`${WAVE_PATH} L 438,145 L 15,145 Z`} fill={`url(#${areaGradId})`} />
      {/* Glowing wave line */}
      <path
        d={WAVE_PATH}
        stroke={`url(#${lineGradId})`}
        strokeWidth="3.5"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="drop-shadow-[0_0_8px_rgba(56,189,248,0.85)] drop-shadow-[0_0_18px_rgba(124,58,237,0.6)]"
      />
      {/* Nodes matching reference image */}
      {WAVE_DOTS.map(([cx, cy], i) => (
        <g key={i}>
          <circle cx={cx} cy={cy} r="6" fill="#38bdf8" opacity="0.35" />
          <circle
            cx={cx}
            cy={cy}
            r="2.8"
            fill="#ffffff"
            className="drop-shadow-[0_0_6px_rgba(255,255,255,0.95)]"
          />
        </g>
      ))}
    </svg>
  );
}
