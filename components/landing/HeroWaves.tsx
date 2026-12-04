"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Fond animé du hero : les trois vagues du logo, répétées en lignes fines qui
 * dérivent lentement vers la gauche. Décoratif, hors de l’arbre
 * d’accessibilité.
 *
 * - Uniquement `transform` (translateX), boucle de 48 à 80 s, sans à-coup :
 *   chaque calque fait deux fois la largeur du hero et se décale de moitié.
 * - Arrêtée hors écran (IntersectionObserver).
 * - En `prefers-reduced-motion: reduce`, rien ne bouge (voir `.brand-waves`
 *   dans app/site.css).
 */

const WIDTH = 2880; // viewBox : 12 périodes de 240, la moitié tombe sur une période
const PERIOD = 240;

function wavePath(y: number, amp: number): string {
  let d = `M0 ${y} Q ${PERIOD / 4} ${y - amp} ${PERIOD / 2} ${y}`;
  for (let x = PERIOD; x <= WIDTH; x += PERIOD / 2) d += ` T ${x} ${y}`;
  return d;
}

// Trois calques, comme les trois vagues du logo : du plus net au plus léger,
// du plus lent au plus rapide.
const LAYERS = [
  { lines: [140, 440, 740], amp: 26, opacity: 1, duration: "80s" },
  { lines: [240, 540], amp: 20, opacity: 0.7, duration: "64s" },
  { lines: [340, 640], amp: 14, opacity: 0.45, duration: "48s" },
];

export function HeroWaves() {
  const root = useRef<HTMLDivElement>(null);
  const [offscreen, setOffscreen] = useState(false);

  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setOffscreen(!entry.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div
      ref={root}
      aria-hidden
      className="brand-waves pointer-events-none absolute inset-0 -z-10 overflow-hidden"
      data-paused={offscreen ? "true" : undefined}
    >
      {LAYERS.map((layer, i) => (
        <div
          key={i}
          className="brand-waves__layer absolute inset-y-0 left-0 w-[200%]"
          style={{ animationDuration: layer.duration, opacity: layer.opacity }}
        >
          <svg
            className="h-full w-full"
            viewBox={`0 0 ${WIDTH} 880`}
            preserveAspectRatio="none"
            aria-hidden
            focusable="false"
          >
            {layer.lines.map((y) => (
              <path
                key={y}
                d={wavePath(y, layer.amp)}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
        </div>
      ))}
    </div>
  );
}
