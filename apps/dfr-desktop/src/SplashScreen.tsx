import { useEffect, useState, type CSSProperties } from "react";
import "./SplashScreen.css";

/** How long the logo plays before it fades; a click or any key ends it sooner. */
const SHOW_MS = 2300;
const FADE_MS = 400;
/** With reduced motion the logo stands still, briefly. */
const REDUCED_SHOW_MS = 700;

/** The fault's colour, near the waveform chart's end marker. */
const FAULT_COLOR = "#e08a12";
/** The end of the trace, where the fault flashes, in the logo's 240-unit view box. */
const FLASH = { x: 165, y: 120 };
/** Sparks thrown out from the flash: direction in degrees (0 = right) and distance. */
const SPARKS = [
  { angle: -95, distance: 46, color: FAULT_COLOR, size: 3.8 },
  { angle: -62, distance: 62, color: "#0284c7", size: 3.2 },
  { angle: -34, distance: 50, color: "#f0b44c", size: 4.4 },
  { angle: -8, distance: 68, color: "#7dd3fc", size: 3.4 },
  { angle: 16, distance: 54, color: FAULT_COLOR, size: 4 },
  { angle: 42, distance: 66, color: "#0284c7", size: 3 },
  { angle: 70, distance: 48, color: "#f0b44c", size: 3.6 },
  { angle: 100, distance: 58, color: "#7dd3fc", size: 3 },
  { angle: -128, distance: 36, color: "#0284c7", size: 2.6 },
  { angle: 132, distance: 38, color: FAULT_COLOR, size: 2.6 },
];

type Phase = "playing" | "leaving" | "gone";

/**
 * The opening logo, shown each time the app starts: the tile springs in, the recorder's trace
 * draws itself, and the fault at its end flashes before the start screen appears.
 */
export function SplashScreen({ title, subtitle }: { title: string; subtitle: string }) {
  const [phase, setPhase] = useState<Phase>("playing");

  useEffect(() => {
    if (phase !== "playing") return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setPhase("leaving"), reduced ? REDUCED_SHOW_MS : SHOW_MS);
    const skip = () => setPhase("leaving");
    window.addEventListener("keydown", skip);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", skip);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "leaving") return;
    const timer = window.setTimeout(() => setPhase("gone"), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === "gone") return null;

  return (
    <div
      className={`splash${phase === "leaving" ? " leaving" : ""}`}
      aria-hidden="true"
      onPointerDown={() => setPhase("leaving")}
    >
      <svg className="splash-logo" viewBox="0 0 240 240" width="200" height="200">
        <defs>
          <linearGradient id="splash-tile-fill" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#0ea5e9" />
            <stop offset="1" stopColor="#0369a1" />
          </linearGradient>
          <radialGradient id="splash-glow-fill">
            <stop offset="0" stopColor="#0284c7" stopOpacity="0.28" />
            <stop offset="1" stopColor="#0284c7" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle className="splash-glow" cx="120" cy="120" r="112" fill="url(#splash-glow-fill)" />
        <g className="splash-tile">
          <rect x="60" y="60" width="120" height="120" rx="28" fill="url(#splash-tile-fill)" />
          {/* The brand mark's sine with a fault spike, at five times its 20-unit size. */}
          <g transform="translate(70 70) scale(5)">
            <path className="splash-trace" pathLength={1} d="M1 10 Q3.5 4 6 10 T11 10 L13 3 L15 17 L16.5 10 H19" />
          </g>
        </g>
        <circle className="splash-ripple" cx={FLASH.x} cy={FLASH.y} r="6" />
        {SPARKS.map((spark) => {
          const radians = (spark.angle * Math.PI) / 180;
          return (
            <circle
              key={spark.angle}
              className="splash-spark"
              cx={FLASH.x}
              cy={FLASH.y}
              r={spark.size}
              fill={spark.color}
              style={{
                "--dx": `${Math.cos(radians) * spark.distance}px`,
                "--dy": `${Math.sin(radians) * spark.distance}px`,
              } as CSSProperties}
            />
          );
        })}
        <circle className="splash-dot" cx={FLASH.x} cy={FLASH.y} r="6" />
      </svg>
      <div className="splash-name">
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </div>
    </div>
  );
}
