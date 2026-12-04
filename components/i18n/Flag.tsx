// Drapeaux en SVG : les emoji drapeaux ne s'affichent pas sous Windows, qui
// écrit à leur place les lettres « DZ », « FR », « US ».
//
// Décoratifs : le nom de la langue est toujours écrit à côté, ou porté par le
// bouton qui les contient. Le contour (`ring`) détache les parties blanches
// du fond.

import type { Locale } from '@/i18n/config'

const FRAME = 'inline-block shrink-0 overflow-hidden rounded-[3px] ring-1 ring-ink/15'

function Algeria() {
  return (
    <svg viewBox="0 0 900 600" className="block size-full" preserveAspectRatio="xMidYMid slice">
      <path fill="#fff" d="M0 0h900v600H0z" />
      <path fill="#006233" d="M0 0h450v600H0z" />
      <path
        fill="#d21034"
        d="M579.904 225a150 150 0 1 0 0 150 120 120 0 1 1 0-150M585 300l-135.676-44.084L533.17 371.32V228.68l-83.846 115.404z"
      />
    </svg>
  )
}

function France() {
  return (
    <svg viewBox="0 0 3 2" className="block size-full" preserveAspectRatio="none">
      <path fill="#002395" d="M0 0h1v2H0z" />
      <path fill="#fff" d="M1 0h1v2H1z" />
      <path fill="#ed2939" d="M2 0h1v2H2z" />
    </svg>
  )
}

// 13 bandes, canton bleu ; à 20 px les 50 étoiles seraient illisibles, elles
// sont rendues en semis de points (9 rangées alternant 6 et 5).
const US_STARS: Array<[number, number]> = []
for (let row = 0; row < 9; row++) {
  const count = row % 2 === 0 ? 6 : 5
  for (let col = 0; col < count; col++) {
    US_STARS.push([247 + (row % 2) * 247 + col * 494, 210 + row * 210])
  }
}

function UnitedStates() {
  return (
    <svg viewBox="0 0 7410 3900" className="block size-full" preserveAspectRatio="xMidYMid slice">
      <path fill="#b22234" d="M0 0h7410v3900H0z" />
      <path
        stroke="#fff"
        strokeWidth="300"
        d="M0 450h7410M0 1050h7410M0 1650h7410M0 2250h7410M0 2850h7410M0 3450h7410"
      />
      <path fill="#3c3b6e" d="M0 0h2964v2100H0z" />
      {US_STARS.map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="80" fill="#fff" />
      ))}
    </svg>
  )
}

const FLAGS: Record<Locale, () => React.JSX.Element> = {
  ar: Algeria,
  fr: France,
  en: UnitedStates,
}

export function Flag({ locale, className = 'h-3.5 w-5' }: { locale: Locale; className?: string }) {
  const Svg = FLAGS[locale]
  return (
    <span aria-hidden className={`${FRAME} ${className}`}>
      <Svg />
    </span>
  )
}
