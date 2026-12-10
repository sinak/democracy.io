/**
 * Subtle monochrome architectural linework evoking the U.S. House chamber
 * amphitheater and Capitol gallery arches. Pure inline SVG — no external assets.
 */
export function ChamberBackdrop({ variant = "hero" }: { variant?: "hero" | "banner" }) {
  if (variant === "banner") {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 240"
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none absolute inset-0 h-full w-full select-none"
      >
        <defs>
          <radialGradient id="banner-mist" cx="35%" cy="50%" r="65%">
            <stop offset="0%" style={{ stopColor: "var(--color-sand)" }} stopOpacity="0.92" />
            <stop offset="65%" style={{ stopColor: "var(--color-sand)" }} stopOpacity="0.55" />
            <stop offset="100%" style={{ stopColor: "var(--color-sand)" }} stopOpacity="0.2" />
          </radialGradient>
        </defs>
        <g fill="none" stroke="currentColor" className="text-ink" strokeOpacity="0.085" strokeWidth="1">
          {/* Classical gallery arches across right & upper horizon */}
          {Array.from({ length: 12 }).map((_, i) => {
            const x = i * 120;
            return (
              <g key={i}>
                <path d={`M ${x + 14} 240 V 96 A 46 46 0 0 1 ${x + 106} 96 V 240`} />
                <line x1={x} y1="0" x2={x} y2="240" strokeOpacity="0.04" />
              </g>
            );
          })}
          <line x1="0" y1="36" x2="1440" y2="36" strokeOpacity="0.09" />
          <line x1="0" y1="44" x2="1440" y2="44" strokeOpacity="0.06" />
          {/* Sweeping chamber arc */}
          <ellipse cx="1060" cy="340" rx="520" ry="210" strokeOpacity="0.07" />
          <ellipse cx="1060" cy="340" rx="640" ry="260" strokeOpacity="0.055" />
        </g>
        <rect width="1440" height="240" fill="url(#banner-mist)" />
      </svg>
    );
  }

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1440 680"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 h-full w-full select-none"
    >
      <defs>
        <radialGradient id="chamber-mist" cx="50%" cy="46%" r="54%">
          <stop offset="0%" style={{ stopColor: "var(--color-sand)" }} stopOpacity="0.94" />
          <stop offset="58%" style={{ stopColor: "var(--color-sand)" }} stopOpacity="0.72" />
          <stop offset="100%" style={{ stopColor: "var(--color-sand)" }} stopOpacity="0.18" />
        </radialGradient>
        <linearGradient id="chamber-top-fade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: "var(--color-sand-2)" }} stopOpacity="0.55" />
          <stop offset="35%" style={{ stopColor: "var(--color-sand)" }} stopOpacity="0" />
          <stop offset="85%" style={{ stopColor: "var(--color-sand)" }} stopOpacity="0" />
          <stop offset="100%" style={{ stopColor: "var(--color-sand-2)" }} stopOpacity="0.55" />
        </linearGradient>
      </defs>

      <rect width="1440" height="680" fill="url(#chamber-top-fade)" />

      <g fill="none" stroke="currentColor" className="text-ink">
        {/* Upper chamber entablature & coffered ceiling lines */}
        <line x1="0" y1="34" x2="1440" y2="34" strokeOpacity="0.09" strokeWidth="1" />
        <line x1="0" y1="42" x2="1440" y2="42" strokeOpacity="0.06" strokeWidth="1" />
        <line x1="0" y1="224" x2="1440" y2="224" strokeOpacity="0.08" strokeWidth="1" />
        <line x1="0" y1="232" x2="1440" y2="232" strokeOpacity="0.05" strokeWidth="1" />

        {/* Classical upper gallery colonnade & arches */}
        {Array.from({ length: 12 }).map((_, i) => {
          const x = i * 120;
          return (
            <g key={i} strokeOpacity="0.075" strokeWidth="1">
              {/* Arch bay */}
              <path d={`M ${x + 18} 224 V 114 A 42 42 0 0 1 ${x + 102} 114 V 224`} />
              {/* Inner recessed arch */}
              <path d={`M ${x + 28} 224 V 118 A 32 32 0 0 1 ${x + 92} 118 V 224`} strokeOpacity="0.045" />
              {/* Pilaster */}
              <line x1={x} y1="42" x2={x} y2="224" strokeOpacity="0.09" />
              <line x1={x + 6} y1="42" x2={x + 6} y2="224" strokeOpacity="0.04" />
            </g>
          );
        })}

        {/* Concentric House chamber amphitheater seating arcs */}
        {[290, 355, 420, 488, 560, 636, 716, 800, 888].map((rx, idx) => {
          const ry = Math.round(rx * 0.44);
          return (
            <ellipse
              key={rx}
              cx="720"
              cy="755"
              rx={rx}
              ry={ry}
              strokeOpacity={idx % 2 === 0 ? "0.09" : "0.055"}
              strokeWidth={idx % 3 === 0 ? "1.25" : "1"}
            />
          );
        })}

        {/* Radial chamber aisles radiating from rostrum */}
        {[-68, -50, -34, -18, 0, 18, 34, 50, 68].map((deg) => {
          const rad = ((deg - 90) * Math.PI) / 180;
          const x1 = 720 + Math.cos(rad) * 240;
          const y1 = 755 + Math.sin(rad) * 105;
          const x2 = 720 + Math.cos(rad) * 920;
          const y2 = 755 + Math.sin(rad) * 410;
          return <line key={deg} x1={x1} y1={y1} x2={x2} y2={y2} strokeOpacity="0.06" strokeWidth="1" />;
        })}

        {/* Overhead rotunda halo arcs */}
        <ellipse cx="720" cy="-140" rx="520" ry="220" strokeOpacity="0.075" strokeWidth="1" />
        <ellipse cx="720" cy="-140" rx="680" ry="285" strokeOpacity="0.05" strokeWidth="1" />
      </g>

      {/* Atmospheric stone mist veil keeping foreground crisp and legible */}
      <rect width="1440" height="680" fill="url(#chamber-mist)" />
    </svg>
  );
}
