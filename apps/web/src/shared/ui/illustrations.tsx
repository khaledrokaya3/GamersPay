import React from 'react';

/**
 * Global 3D Vector Illustration Service
 * Cyber Glass theme with transparent backgrounds and neon glow filters
 */

export function HuaweiLogo3D({ className = 'h-20 w-20' }: { className?: string }) {
  return (
    <div className={`relative flex items-center justify-center shrink-0 ${className}`}>
      {/* Soft Ambient Red Aura */}
      <div className="absolute inset-2 rounded-full bg-rose-600/20 blur-xl pointer-events-none" />
      <img
        src="/icons/huawei.svg"
        alt="Huawei"
        className="relative h-full w-full object-contain drop-shadow-[0_8px_22px_rgba(237,28,36,0.45)] transition-transform duration-300 hover:scale-105"
      />
    </div>
  );
}

export function GearUpLogo3D({ className = 'h-20 w-20' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_24px_rgba(0,210,255,0.45)] transition-transform duration-300 hover:scale-105`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="gearGlow" x="-25%" y="-25%" width="150%" height="150%">
          <feGaussianBlur stdDeviation="3.5" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient
          id="gearupShield"
          x1="15"
          y1="15"
          x2="85"
          y2="85"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#0f2b48" />
          <stop offset="50%" stopColor="#08182b" />
          <stop offset="100%" stopColor="#040b15" />
        </linearGradient>
        <linearGradient
          id="gearupCyan"
          x1="20"
          y1="15"
          x2="80"
          y2="85"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#a5f3fc" />
          <stop offset="25%" stopColor="#00d2ff" />
          <stop offset="70%" stopColor="#0284c7" />
          <stop offset="100%" stopColor="#1d4ed8" />
        </linearGradient>
        <linearGradient id="gearupAccent" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#2563eb" />
        </linearGradient>
      </defs>

      {/* Cyber Neon Aura */}
      <circle cx="50" cy="50" r="38" fill="#00d2ff" opacity="0.18" filter="blur(14px)" />

      {/* Hexagonal / Shield Base */}
      <path
        d="M50 10 L84 26 L84 68 L50 88 L16 68 L16 26 Z"
        fill="url(#gearupShield)"
        stroke="#00d2ff"
        strokeWidth="1.8"
        strokeOpacity="0.8"
      />
      <path
        d="M50 16 L78 30 L78 64 L50 82 L22 64 L22 30 Z"
        fill="#040c1a"
        fillOpacity="0.85"
        stroke="#38bdf8"
        strokeWidth="1"
        strokeOpacity="0.35"
      />

      {/* Precision Gear Cogs on Perimeter */}
      <g stroke="#00d2ff" strokeWidth="2" strokeOpacity="0.6">
        <line x1="50" y1="6" x2="50" y2="10" />
        <line x1="84" y1="26" x2="88" y2="24" />
        <line x1="84" y1="68" x2="88" y2="70" />
        <line x1="50" y1="88" x2="50" y2="92" />
        <line x1="16" y1="68" x2="12" y2="70" />
        <line x1="16" y1="26" x2="12" y2="24" />
      </g>

      {/* Dynamic Stylized "G" with Acceleration Chevrons */}
      <g filter="url(#gearGlow)">
        {/* Top Arc of G */}
        <path
          d="M68 34 C64 26 58 24 50 24 C36 24 28 35 28 50 C28 65 37 74 50 74 C62 74 68 66 70 56 L50 56 L50 48 L78 48 C78 64 70 82 50 82 C30 82 20 68 20 50 C20 31 32 16 50 16 C62 16 71 22 76 31 Z"
          fill="url(#gearupCyan)"
        />

        {/* Upward Booster Lightning Arrow */}
        <path d="M52 28 L66 40 L58 40 L62 52 L48 42 L56 42 Z" fill="#ffffff" opacity="0.9" />

        {/* Speed Chevron 1 */}
        <path
          d="M74 38 L80 43 L74 48"
          fill="none"
          stroke="#00d2ff"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Speed Chevron 2 */}
        <path
          d="M80 34 L88 43 L80 52"
          fill="none"
          stroke="#38bdf8"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.75"
        />
      </g>

      {/* Tiny Cyan Sparkles */}
      <circle cx="50" cy="50" r="2.5" fill="#ffffff" filter="url(#gearGlow)" />
    </svg>
  );
}

export function ProfitGrowth3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(0,230,118,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="greenGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient id="barG1" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#34d399" />
          <stop offset="100%" stopColor="#065f46" />
        </linearGradient>
        <linearGradient id="barG2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#00e676" />
          <stop offset="100%" stopColor="#047857" />
        </linearGradient>
        <linearGradient id="goldCoinD" x1="0" y1="0" x2="16" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fef08a" />
          <stop offset="40%" stopColor="#facc15" />
          <stop offset="100%" stopColor="#ca8a04" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#00e676" opacity="0.18" filter="blur(14px)" />

      {/* Isometric Floor */}
      <path
        d="M50 64 L88 78 L50 92 L12 78 Z"
        fill="#064e3b"
        fillOpacity="0.4"
        stroke="#10b981"
        strokeWidth="0.8"
        strokeOpacity="0.5"
      />

      {/* Bar 1 */}
      <path d="M22 55 L32 59 L32 76 L22 72 Z" fill="#059669" stroke="#34d399" strokeWidth="0.8" />
      <path d="M32 59 L38 56 L38 73 L32 76 Z" fill="#047857" stroke="#34d399" strokeWidth="0.8" />
      <path d="M22 55 L28 52 L38 56 L32 59 Z" fill="#6ee7b7" stroke="#a7f3d0" strokeWidth="0.8" />

      {/* Bar 2 */}
      <path d="M42 45 L52 49 L52 80 L42 76 Z" fill="#10b981" stroke="#34d399" strokeWidth="0.8" />
      <path d="M52 49 L58 46 L58 77 L52 80 Z" fill="#065f46" stroke="#34d399" strokeWidth="0.8" />
      <path d="M42 45 L48 42 L58 46 L52 49 Z" fill="#34d399" stroke="#a7f3d0" strokeWidth="0.8" />

      {/* Bar 3 */}
      <path d="M62 30 L74 35 L74 84 L62 79 Z" fill="url(#barG2)" stroke="#00e676" strokeWidth="1" />
      <path d="M74 35 L80 32 L80 81 L74 84 Z" fill="#065f46" stroke="#00e676" strokeWidth="1" />
      <path d="M62 30 L68 27 L80 32 L74 35 Z" fill="#ecfdf5" stroke="#ffffff" strokeWidth="1" />

      {/* Arrow */}
      <g filter="url(#greenGlow)">
        <path
          d="M18 64 Q 40 54, 52 38 T 82 18"
          fill="none"
          stroke="#00e676"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <path d="M82 18 L70 20 L76 26 Z" fill="#ffffff" stroke="#00e676" strokeWidth="1" />
        <circle cx="82" cy="18" r="3" fill="#ffffff" />
      </g>

      {/* Floating Coin */}
      <ellipse
        cx="26"
        cy="36"
        rx="9"
        ry="5.5"
        transform="rotate(-15 26 36)"
        fill="url(#goldCoinD)"
        stroke="#fef08a"
        strokeWidth="1"
      />
      <text
        x="25.5"
        y="38"
        fontSize="6.5"
        fontWeight="bold"
        fill="#78350f"
        textAnchor="middle"
        transform="rotate(-15 26 36)"
      >
        $
      </text>
    </svg>
  );
}

export function DailyProfit3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(244,63,94,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="roseGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient
          id="roseHand"
          x1="20"
          y1="40"
          x2="80"
          y2="90"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#fb7185" />
          <stop offset="50%" stopColor="#e11d48" />
          <stop offset="100%" stopColor="#881337" />
        </linearGradient>
        <linearGradient id="roseCoin" x1="0" y1="0" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fef08a" />
          <stop offset="40%" stopColor="#facc15" />
          <stop offset="100%" stopColor="#ca8a04" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#f43f5e" opacity="0.18" filter="blur(14px)" />

      {/* Floating Gold Coin descending */}
      <g filter="url(#roseGlow)">
        <ellipse
          cx="50"
          cy="30"
          rx="15"
          ry="9"
          fill="url(#roseCoin)"
          stroke="#fef08a"
          strokeWidth="1.2"
        />
        <ellipse cx="50" cy="30" rx="11" ry="6" fill="none" stroke="#b45309" strokeWidth="0.8" />
        <text x="49.5" y="33" fontSize="9" fontWeight="bold" fill="#78350f" textAnchor="middle">
          $
        </text>
      </g>

      {/* 3D Cupped Cyber Hand */}
      <path
        d="M24 64 C24 58 30 55 38 56 L62 56 C70 55 76 58 76 64 L76 72 C76 80 68 86 58 86 L42 86 C32 86 24 80 24 72 Z"
        fill="url(#roseHand)"
        stroke="#fecdd3"
        strokeWidth="1.2"
      />
      <ellipse cx="50" cy="74" rx="20" ry="7" fill="#4c0519" stroke="#fda4af" strokeWidth="1" />

      {/* Sparkles */}
      <path d="M78 36 L80 39 L83 40.5 L80 42 L78 45 L76 42 L73 40.5 L76 39 Z" fill="#fde047" />
      <path
        d="M22 42 L23.5 44 L26 45 L23.5 46 L22 48.5 L20.5 46 L18 45 L20.5 44 Z"
        fill="#fda4af"
      />
    </svg>
  );
}

export function TotalCapital3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(14,165,233,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="skyGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient
          id="vaultBase"
          x1="15"
          y1="40"
          x2="85"
          y2="90"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="50%" stopColor="#0284c7" />
          <stop offset="100%" stopColor="#0c4a6e" />
        </linearGradient>
        <linearGradient
          id="goldCapCoin"
          x1="0"
          y1="0"
          x2="16"
          y2="16"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#fef08a" />
          <stop offset="50%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#b45309" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#0284c7" opacity="0.2" filter="blur(14px)" />

      {/* Coin 1 Bottom */}
      <path
        d="M25 66 C25 60 36 56 50 56 C64 56 75 60 75 66 L75 74 C75 80 64 84 50 84 C36 84 25 80 25 74 Z"
        fill="#0369a1"
        stroke="#38bdf8"
        strokeWidth="1"
      />
      <ellipse
        cx="50"
        cy="66"
        rx="25"
        ry="9"
        fill="url(#vaultBase)"
        stroke="#7dd3fc"
        strokeWidth="1"
      />

      {/* Coin 2 Middle */}
      <path
        d="M28 54 C28 49 38 45 50 45 C62 45 72 49 72 54 L72 61 C72 66 62 70 50 70 C38 70 28 66 28 61 Z"
        fill="#b45309"
        stroke="#fef08a"
        strokeWidth="1"
      />
      <ellipse
        cx="50"
        cy="54"
        rx="22"
        ry="8"
        fill="url(#goldCapCoin)"
        stroke="#fef08a"
        strokeWidth="1"
      />
      <text x="50" y="57" fontSize="8" fontWeight="bold" fill="#78350f" textAnchor="middle">
        $
      </text>

      {/* Coin 3 Top Standing */}
      <g filter="url(#skyGlow)">
        <ellipse
          cx="50"
          cy="32"
          rx="16"
          ry="16"
          fill="url(#goldCapCoin)"
          stroke="#fef08a"
          strokeWidth="1.2"
        />
        <ellipse cx="50" cy="32" rx="12" ry="12" fill="none" stroke="#b45309" strokeWidth="1" />
        <text x="49.5" y="37" fontSize="13" fontWeight="900" fill="#78350f" textAnchor="middle">
          $
        </text>
      </g>

      {/* Sparkles */}
      <path d="M78 24 L80 27 L83 28.5 L80 30 L78 33 L76 30 L73 28.5 L76 27 Z" fill="#38bdf8" />
      <path d="M20 28 L21.5 30 L24 31 L21.5 32 L20 34 L18.5 32 L16 31 L18.5 30 Z" fill="#fde047" />
    </svg>
  );
}

export function HeroWallet3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(139,92,246,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="hwGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient
          id="walletGrad"
          x1="10"
          y1="20"
          x2="90"
          y2="90"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#a855f7" />
          <stop offset="50%" stopColor="#7c3aed" />
          <stop offset="100%" stopColor="#312e81" />
        </linearGradient>
        <linearGradient id="goldCoin" x1="0" y1="0" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fef08a" />
          <stop offset="40%" stopColor="#facc15" />
          <stop offset="100%" stopColor="#ca8a04" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="38" fill="#7c3aed" opacity="0.2" filter="blur(16px)" />

      {/* Floating Gold Coin 1 */}
      <g filter="url(#hwGlow)">
        <ellipse
          cx="32"
          cy="24"
          rx="10"
          ry="6"
          transform="rotate(-15 32 24)"
          fill="url(#goldCoin)"
          stroke="#fef08a"
          strokeWidth="1"
        />
        <ellipse
          cx="32"
          cy="24"
          rx="7"
          ry="4"
          transform="rotate(-15 32 24)"
          fill="none"
          stroke="#ca8a04"
          strokeWidth="0.8"
        />
        <text
          x="31"
          y="26"
          fontSize="6.5"
          fontWeight="bold"
          fill="#78350f"
          textAnchor="middle"
          transform="rotate(-15 32 24)"
        >
          $
        </text>
      </g>

      {/* Floating Gold Coin 2 */}
      <g filter="url(#hwGlow)">
        <ellipse
          cx="68"
          cy="20"
          rx="12"
          ry="7"
          transform="rotate(20 68 20)"
          fill="url(#goldCoin)"
          stroke="#fef08a"
          strokeWidth="1"
        />
        <ellipse
          cx="68"
          cy="20"
          rx="8.5"
          ry="5"
          transform="rotate(20 68 20)"
          fill="none"
          stroke="#ca8a04"
          strokeWidth="0.8"
        />
        <text
          x="67.5"
          y="22.5"
          fontSize="8"
          fontWeight="bold"
          fill="#78350f"
          textAnchor="middle"
          transform="rotate(20 68 20)"
        >
          $
        </text>
      </g>

      {/* Main 3D Cyber Wallet Body */}
      <rect
        x="14"
        y="34"
        width="72"
        height="52"
        rx="14"
        fill="url(#walletGrad)"
        stroke="#c084fc"
        strokeWidth="1.5"
      />
      <rect x="14" y="34" width="72" height="22" rx="12" fill="#581c87" fillOpacity="0.45" />

      {/* Wallet Flap */}
      <path
        d="M14 42 C14 36 20 32 28 32 L72 32 C80 32 86 36 86 42 L86 52 C86 56 80 58 72 58 L28 58 C20 58 14 56 14 52 Z"
        fill="#9333ea"
        stroke="#e9d5ff"
        strokeWidth="1.2"
      />

      {/* Glowing Neon Emblem / Clasp */}
      <circle
        cx="50"
        cy="58"
        r="8"
        fill="#1e1b4b"
        stroke="#00d2ff"
        strokeWidth="2"
        filter="url(#hwGlow)"
      />
      <circle cx="50" cy="58" r="4" fill="#00d2ff" />
      <text x="50" y="61.5" fontSize="8" fontWeight="900" fill="#ffffff" textAnchor="middle">
        $
      </text>

      {/* Sparkles */}
      <path
        d="M86 48 L87.5 50.5 L90 51.5 L87.5 52.5 L86 55 L84.5 52.5 L82 51.5 L84.5 50.5 Z"
        fill="#fde047"
      />
    </svg>
  );
}

export function BotCyber3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(0,210,255,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="botGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient id="botHead" x1="20" y1="30" x2="80" y2="80" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="50%" stopColor="#0284c7" />
          <stop offset="100%" stopColor="#0f172a" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#0284c7" opacity="0.2" filter="blur(14px)" />

      {/* Antenna */}
      <line x1="50" y1="20" x2="50" y2="30" stroke="#38bdf8" strokeWidth="2.5" />
      <circle
        cx="50"
        cy="18"
        r="4"
        fill="#00e676"
        stroke="#ffffff"
        strokeWidth="1"
        filter="url(#botGlow)"
      />

      {/* Ears */}
      <rect
        x="22"
        y="44"
        width="6"
        height="12"
        rx="2"
        fill="#0284c7"
        stroke="#38bdf8"
        strokeWidth="1"
      />
      <rect
        x="72"
        y="44"
        width="6"
        height="12"
        rx="2"
        fill="#0284c7"
        stroke="#38bdf8"
        strokeWidth="1"
      />

      {/* 3D Head */}
      <rect
        x="26"
        y="30"
        width="48"
        height="40"
        rx="10"
        fill="url(#botHead)"
        stroke="#7dd3fc"
        strokeWidth="1.5"
      />

      {/* Visor Screen */}
      <rect
        x="32"
        y="38"
        width="36"
        height="18"
        rx="6"
        fill="#090d16"
        stroke="#0284c7"
        strokeWidth="1"
      />

      {/* Glowing Cyber Eyes */}
      <circle cx="42" cy="47" r="3.5" fill="#00d2ff" filter="url(#botGlow)" />
      <circle cx="58" cy="47" r="3.5" fill="#00d2ff" filter="url(#botGlow)" />

      {/* Cyber Smile */}
      <line
        x1="42"
        y1="62"
        x2="58"
        y2="62"
        stroke="#38bdf8"
        strokeWidth="2"
        strokeLinecap="round"
      />

      {/* Neck */}
      <rect
        x="44"
        y="70"
        width="12"
        height="8"
        rx="2"
        fill="#0c4a6e"
        stroke="#38bdf8"
        strokeWidth="1"
      />

      {/* Floating Gear */}
      <circle
        cx="78"
        cy="30"
        r="7"
        fill="#1e293b"
        stroke="#facc15"
        strokeWidth="1.5"
        strokeDasharray="3 2"
      />
    </svg>
  );
}

export function YuanExchange3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(14,165,233,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="yuanGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient
          id="yuanCoinGrad"
          x1="20"
          y1="20"
          x2="80"
          y2="80"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="50%" stopColor="#0284c7" />
          <stop offset="100%" stopColor="#0c4a6e" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#0284c7" opacity="0.2" filter="blur(14px)" />

      {/* Orbital Exchange Ring */}
      <ellipse
        cx="50"
        cy="52"
        rx="42"
        ry="18"
        transform="rotate(-15 50 52)"
        fill="none"
        stroke="#38bdf8"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        opacity="0.7"
      />

      {/* 3D Yuan Coin */}
      <g filter="url(#yuanGlow)">
        <path
          d="M26 48 C26 36 36 28 50 28 C64 28 74 36 74 48 L74 54 C74 66 64 74 50 74 C36 74 26 66 26 54 Z"
          fill="#0369a1"
          stroke="#7dd3fc"
          strokeWidth="1.2"
        />
        <ellipse
          cx="50"
          cy="48"
          rx="24"
          ry="14"
          fill="url(#yuanCoinGrad)"
          stroke="#bae6fd"
          strokeWidth="1.2"
        />
        <text x="50" y="54" fontSize="18" fontWeight="900" fill="#ffffff" textAnchor="middle">
          ¥
        </text>
      </g>

      {/* Currency Transfer Arrows */}
      <path
        d="M78 30 L84 32 L82 38"
        fill="none"
        stroke="#38bdf8"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M22 68 L16 66 L18 60"
        fill="none"
        stroke="#38bdf8"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function EgpPound3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(168,85,247,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="egpGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient id="egpGrad" x1="20" y1="20" x2="80" y2="80" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#c084fc" />
          <stop offset="50%" stopColor="#7c3aed" />
          <stop offset="100%" stopColor="#312e81" />
        </linearGradient>
        <linearGradient id="egpGold" x1="0" y1="0" x2="20" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fef08a" />
          <stop offset="50%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#78350f" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#7c3aed" opacity="0.2" filter="blur(14px)" />

      {/* 3D EGP Coin */}
      <g filter="url(#egpGlow)">
        <path
          d="M25 48 C25 36 36 28 50 28 C64 28 75 36 75 48 L75 55 C75 67 64 75 50 75 C36 75 25 67 25 55 Z"
          fill="#4338ca"
          stroke="#c084fc"
          strokeWidth="1.2"
        />
        <ellipse
          cx="50"
          cy="48"
          rx="25"
          ry="14"
          fill="url(#egpGrad)"
          stroke="#e9d5ff"
          strokeWidth="1.2"
        />
        <ellipse
          cx="50"
          cy="48"
          rx="19"
          ry="10"
          fill="none"
          stroke="url(#egpGold)"
          strokeWidth="1.5"
        />
        <text x="50" y="53" fontSize="12" fontWeight="900" fill="#fef08a" textAnchor="middle">
          EGP
        </text>
      </g>

      <path d="M80 26 L82 29 L85 30.5 L82 32 L80 35 L78 32 L75 30.5 L78 29 Z" fill="#fde047" />
      <path d="M22 66 L23.5 68 L26 69 L23.5 70 L22 72 L20.5 70 L18 69 L20.5 68 Z" fill="#c084fc" />
    </svg>
  );
}

export function InventoryCrate3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(168,85,247,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="crateGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient
          id="crateFront"
          x1="20"
          y1="50"
          x2="60"
          y2="90"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#7c3aed" />
          <stop offset="100%" stopColor="#312e81" />
        </linearGradient>
        <linearGradient
          id="crateSide"
          x1="50"
          y1="50"
          x2="80"
          y2="80"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#5b21b6" />
          <stop offset="100%" stopColor="#1e1b4b" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#7c3aed" opacity="0.2" filter="blur(14px)" />

      {/* 3D Isometric Crate */}
      <path d="M50 28 L78 40 L50 52 L22 40 Z" fill="#a855f7" stroke="#c084fc" strokeWidth="1.2" />
      <path
        d="M22 40 L50 52 L50 82 L22 70 Z"
        fill="url(#crateFront)"
        stroke="#818cf8"
        strokeWidth="1.2"
      />
      <path
        d="M50 52 L78 40 L78 70 L50 82 Z"
        fill="url(#crateSide)"
        stroke="#6366f1"
        strokeWidth="1.2"
      />

      {/* Hologram Card Rising Out */}
      <g filter="url(#crateGlow)">
        <path
          d="M42 20 L58 20 L58 36 L42 36 Z"
          rx="2"
          fill="#00d2ff"
          fillOpacity="0.4"
          stroke="#38bdf8"
          strokeWidth="1"
        />
        <line x1="45" y1="26" x2="55" y2="26" stroke="#ffffff" strokeWidth="1" />
        <line x1="45" y1="30" x2="52" y2="30" stroke="#ffffff" strokeWidth="1" />
      </g>
    </svg>
  );
}

export function ConverterOrbit3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(6,182,212,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="convGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#06b6d4" opacity="0.2" filter="blur(14px)" />

      {/* Double Exchange Arrows Loop */}
      <g filter="url(#convGlow)">
        <path
          d="M30 38 C34 26, 66 26, 72 38"
          fill="none"
          stroke="#22d3ee"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path d="M72 38 L62 38 L68 30 Z" fill="#22d3ee" />

        <path
          d="M70 62 C66 74, 34 74, 28 62"
          fill="none"
          stroke="#a855f7"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path d="M28 62 L38 62 L32 70 Z" fill="#a855f7" />
      </g>

      {/* Left Currency Pill (EGP) */}
      <circle cx="30" cy="50" r="13" fill="#1e1b4b" stroke="#818cf8" strokeWidth="1.5" />
      <text x="30" y="54" fontSize="7.5" fontWeight="900" fill="#e0e7ff" textAnchor="middle">
        EGP
      </text>

      {/* Right Currency Pill (USD) */}
      <circle cx="70" cy="50" r="13" fill="#082f49" stroke="#38bdf8" strokeWidth="1.5" />
      <text x="70" y="54" fontSize="8" fontWeight="900" fill="#38bdf8" textAnchor="middle">
        $
      </text>
    </svg>
  );
}

export function OrdersBox3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(59,130,246,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="ordersGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient id="boxGrad" x1="20" y1="20" x2="80" y2="80" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#60a5fa" />
          <stop offset="50%" stopColor="#3b82f6" />
          <stop offset="100%" stopColor="#1e3a8a" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#3b82f6" opacity="0.18" filter="blur(14px)" />

      {/* Shopping Bag / Cyber Box */}
      <rect
        x="25"
        y="36"
        width="50"
        height="50"
        rx="10"
        fill="url(#boxGrad)"
        stroke="#93c5fd"
        strokeWidth="1.5"
      />
      {/* Handle */}
      <path
        d="M38 36 C38 22 62 22 62 36"
        fill="none"
        stroke="#bfdbfe"
        strokeWidth="3"
        strokeLinecap="round"
      />

      {/* Checkmark Badge */}
      <g filter="url(#ordersGlow)">
        <circle cx="68" cy="40" r="12" fill="#10b981" stroke="#ffffff" strokeWidth="1.5" />
        <path
          d="M63 40 L67 44 L74 36"
          fill="none"
          stroke="#ffffff"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

export function StockChart3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(0,210,255,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="scGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient id="scBar1" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#0369a1" />
        </linearGradient>
        <linearGradient id="scBar2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#00d2ff" />
          <stop offset="100%" stopColor="#0284c7" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#00d2ff" opacity="0.2" filter="blur(14px)" />

      {/* Isometric Floor */}
      <path
        d="M50 66 L86 80 L50 94 L14 80 Z"
        fill="#0c4a6e"
        fillOpacity="0.5"
        stroke="#0284c7"
        strokeWidth="1"
      />

      {/* 3D Bar 1 */}
      <path
        d="M24 58 L34 62 L34 78 L24 74 Z"
        fill="url(#scBar1)"
        stroke="#38bdf8"
        strokeWidth="0.8"
      />
      <path d="M34 62 L40 59 L40 75 L34 78 Z" fill="#075985" stroke="#38bdf8" strokeWidth="0.8" />
      <path d="M24 58 L30 55 L40 59 L34 62 Z" fill="#7dd3fc" stroke="#bae6fd" strokeWidth="0.8" />

      {/* 3D Bar 2 */}
      <path
        d="M44 46 L54 50 L54 82 L44 78 Z"
        fill="url(#scBar1)"
        stroke="#38bdf8"
        strokeWidth="0.8"
      />
      <path d="M54 50 L60 47 L60 79 L54 82 Z" fill="#075985" stroke="#38bdf8" strokeWidth="0.8" />
      <path d="M44 46 L50 43 L60 47 L54 50 Z" fill="#7dd3fc" stroke="#bae6fd" strokeWidth="0.8" />

      {/* 3D Bar 3 */}
      <path
        d="M64 30 L76 35 L76 86 L64 81 Z"
        fill="url(#scBar2)"
        stroke="#00d2ff"
        strokeWidth="1"
      />
      <path d="M76 35 L82 32 L82 83 L76 86 Z" fill="#0369a1" stroke="#00d2ff" strokeWidth="1" />
      <path d="M64 30 L70 27 L82 32 L76 35 Z" fill="#e0f2fe" stroke="#ffffff" strokeWidth="1" />

      {/* Ascending Stock Line with Arrow */}
      <g filter="url(#scGlow)">
        <path
          d="M18 66 Q 42 56, 54 40 T 84 18"
          fill="none"
          stroke="#00d2ff"
          strokeWidth="3.5"
          strokeLinecap="round"
        />
        <path d="M84 18 L72 20 L78 26 Z" fill="#ffffff" stroke="#00d2ff" strokeWidth="1" />
        <circle cx="84" cy="18" r="3" fill="#ffffff" />
      </g>
    </svg>
  );
}

export function YieldPercent3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(0,230,118,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="ypGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient
          id="donutGrad"
          x1="10"
          y1="10"
          x2="90"
          y2="90"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#34d399" />
          <stop offset="50%" stopColor="#059669" />
          <stop offset="100%" stopColor="#064e3b" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#00e676" opacity="0.2" filter="blur(14px)" />

      {/* 3D Angled Donut Base */}
      <ellipse cx="50" cy="56" rx="34" ry="24" fill="#064e3b" stroke="#059669" strokeWidth="1.5" />
      <ellipse
        cx="50"
        cy="50"
        rx="34"
        ry="24"
        fill="url(#donutGrad)"
        stroke="#6ee7b7"
        strokeWidth="1.5"
      />

      {/* Inner Cutout */}
      <ellipse cx="50" cy="50" rx="18" ry="12" fill="#0a1228" stroke="#10b981" strokeWidth="1.2" />

      {/* Big % Symbol Floating */}
      <g filter="url(#ypGlow)">
        <text
          x="50"
          y="56"
          fontSize="20"
          fontWeight="900"
          fill="#00e676"
          textAnchor="middle"
          stroke="#ffffff"
          strokeWidth="0.5"
        >
          %
        </text>
      </g>

      {/* Growing Leaf / Sprout */}
      <path
        d="M66 32 C66 22 56 20 54 20 C54 26 58 36 66 32 Z"
        fill="#00e676"
        stroke="#ffffff"
        strokeWidth="1"
        filter="url(#ypGlow)"
      />
    </svg>
  );
}

export function DebtHand3D({ className = 'h-16 w-16' }: { className?: string }) {
  return (
    <svg
      className={`${className} shrink-0 drop-shadow-[0_8px_20px_rgba(244,63,94,0.4)]`}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <filter id="dhGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <linearGradient id="dhHand" x1="20" y1="40" x2="80" y2="80" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f43f5e" />
          <stop offset="100%" stopColor="#881337" />
        </linearGradient>
      </defs>

      <circle cx="50" cy="50" r="36" fill="#f43f5e" opacity="0.18" filter="blur(14px)" />

      {/* Hand Holding Coins */}
      <path
        d="M26 62 C26 56 32 54 40 54 L60 54 C68 54 74 56 74 62 L74 70 C74 78 66 84 56 84 L44 84 C34 84 26 78 26 70 Z"
        fill="url(#dhHand)"
        stroke="#fda4af"
        strokeWidth="1.2"
      />
      {/* 2 Coins in Hand */}
      <ellipse
        cx="44"
        cy="46"
        rx="10"
        ry="6"
        fill="#facc15"
        stroke="#fef08a"
        strokeWidth="1"
        filter="url(#dhGlow)"
      />
      <ellipse
        cx="56"
        cy="40"
        rx="10"
        ry="6"
        fill="#fbbf24"
        stroke="#fef08a"
        strokeWidth="1"
        filter="url(#dhGlow)"
      />
    </svg>
  );
}

export const HuaweiPoints3D = HuaweiLogo3D;
