import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { OG_IMAGE, SITE_HOST, SITE_NAME, SITE_TAGLINE } from "@/lib/seo";

// Image de partage par défaut (LinkedIn, WhatsApp, X, Facebook), héritée par
// toutes les pages. Générée au build : aucun fichier à maintenir à la main.
//
// Couleurs de app/tokens.css converties en hex (Satori ne lit ni les
// variables CSS ni oklch). Police : Plus Jakarta Sans en TTF, dans
// assets/fonts (next/og ne lit pas le woff2 de next/font).

export const alt = OG_IMAGE.alt;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const PAPER_2 = "#eff2f9";
const INK = "#0f1a3d";
const INK_2 = "#454d61";
const ACCENT = "#355edd";

// Le logo, repris de app/icon.svg.
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3B66EC"/><stop offset="100%" stop-color="#14A89F"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/><path d="M16 22 Q 26 14 36 22 T 52 22" stroke="#fff" stroke-width="4.5" stroke-linecap="round" fill="none"/><path d="M16 38 Q 26 30 36 38 T 52 38" stroke="#fff" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.85"/><path d="M16 50 Q 24 44 32 50" stroke="#fff" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.55"/></svg>`;

// Les vagues du fond du hero, figées : trois lignes fines à droite.
function wave(y: number, amp: number) {
  let d = `M0 ${y} Q 60 ${y - amp} 120 ${y}`;
  for (let x = 240; x <= 720; x += 120) d += ` T ${x} ${y}`;
  return d;
}
const WAVES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 630" width="720" height="630">${[
  [150, 26, 1],
  [260, 20, 0.7],
  [370, 26, 1],
  [480, 14, 0.45],
]
  .map(
    ([y, a, o]) =>
      `<path d="${wave(y, a)}" stroke="${ACCENT}" stroke-opacity="${0.22 * o}" stroke-width="3" fill="none" stroke-linecap="round"/>`,
  )
  .join("")}</svg>`;

const svgSrc = (svg: string) =>
  `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

export default async function Image() {
  const [extraBold, medium] = await Promise.all([
    readFile(join(process.cwd(), "assets/fonts/PlusJakartaSans-800.ttf")),
    readFile(join(process.cwd(), "assets/fonts/PlusJakartaSans-500.ttf")),
  ]);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background: PAPER_2,
          fontFamily: "Jakarta",
          position: "relative",
        }}
      >
        <img
          src={svgSrc(WAVES_SVG)}
          width={720}
          height={630}
          alt=""
          style={{ position: "absolute", right: 0, top: 0 }}
        />

        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <img src={svgSrc(LOGO_SVG)} width={64} height={64} alt="" />
          <span style={{ fontSize: 40, fontWeight: 800, color: INK, letterSpacing: "-0.02em" }}>
            {SITE_NAME}
          </span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", maxWidth: 860 }}>
          <span
            style={{
              fontSize: 84,
              fontWeight: 800,
              lineHeight: 1.02,
              letterSpacing: "-0.03em",
              color: INK,
            }}
          >
            {SITE_TAGLINE}
          </span>
          <span
            style={{
              marginTop: 28,
              fontSize: 32,
              fontWeight: 500,
              lineHeight: 1.35,
              color: INK_2,
              maxWidth: 760,
            }}
          >
            Décisions de retour automatisées, et un réseau anti-fraude partagé
            entre boutiques algériennes.
          </span>
        </div>

        <span style={{ fontSize: 26, fontWeight: 500, color: ACCENT }}>{SITE_HOST}</span>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Jakarta", data: extraBold, weight: 800, style: "normal" },
        { name: "Jakarta", data: medium, weight: 500, style: "normal" },
      ],
    },
  );
}
