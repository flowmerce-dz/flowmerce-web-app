import { ImageResponse } from "next/og";

// Icône d'écran d'accueil iOS (180 px, PNG) : iOS ignore les icônes SVG.
// Même tracé que app/icon.svg, sans coins arrondis : iOS applique son propre
// masque.

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="180" height="180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3B66EC"/><stop offset="100%" stop-color="#14A89F"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><path d="M16 22 Q 26 14 36 22 T 52 22" stroke="#fff" stroke-width="4.5" stroke-linecap="round" fill="none"/><path d="M16 38 Q 26 30 36 38 T 52 38" stroke="#fff" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.85"/><path d="M16 50 Q 24 44 32 50" stroke="#fff" stroke-width="4.5" stroke-linecap="round" fill="none" opacity="0.55"/></svg>`;

export default function AppleIcon() {
  const src = `data:image/svg+xml;base64,${Buffer.from(LOGO_SVG).toString("base64")}`;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex" }}>
        <img src={src} width={180} height={180} alt="" />
      </div>
    ),
    size,
  );
}
