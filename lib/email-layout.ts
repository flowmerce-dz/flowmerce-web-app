// lib/email-layout.ts — Flowmerce
//
// Mise en page commune des emails, alignée sur l'UI du site (app/globals.css) :
// fond « page », carte blanche à 16 px, accent indigo unique, sur-titre en
// capitales espacées comme l'écran de connexion, police Plus Jakarta Sans.
//
// Contraintes des clients mail :
//   - tout en tables et styles inline (Gmail retire les <style> partiels,
//     Outlook ignore flex et grid) ;
//   - images en PNG servies en URL absolue (les SVG sont retirés) ;
//   - la police web n'est chargée que par Apple Mail et iOS, les autres
//     retombent sur la pile système ;
//   - schéma clair imposé : le mode sombre automatique de certains clients
//     inverse les couleurs et rend le bouton illisible.

import { escapeHtml } from '@/lib/email'

/** Jetons de app/globals.css, recopiés : un email ne lit pas de variables CSS. */
export const EMAIL_COLORS = {
  page:      '#f7f8fc',
  surface:   '#ffffff',
  deep:      '#16265c',
  ink:       '#0f1a3d',
  body:      '#545f7a',
  faint:     '#6b7593',
  line:      '#e5e8f3',
  brand:     '#4f46e5',
  brandInk:  '#4338ca',
  brandSoft: '#eef0fe',
} as const

const C = EMAIL_COLORS

const FONT =
  "'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

/**
 * URL publique du site, pour les images et les liens des emails : le
 * destinataire ouvre l'email ailleurs que sur la machine qui l'envoie,
 * localhost ne marcherait pas. Production par défaut, `APP_URL` pour une
 * autre cible.
 */
export const EMAIL_BASE_URL = (process.env.APP_URL || 'https://www.flowmerce-dz.com').replace(/\/$/, '')

export interface EmailDetail {
  label: string
  value: string
  /** Lien facultatif sur la valeur (mailto:, tel:, https:). */
  href?: string
}

export interface EmailLayoutInput {
  /** Balise <title>, texte brut. */
  title:     string
  /** Aperçu affiché après l'objet dans la boîte de réception, texte brut. */
  preheader: string
  /** Petit libellé au-dessus du titre, texte brut. */
  eyebrow:   string
  /** Titre de la carte, texte brut. */
  heading:   string
  /** Corps : HTML déjà échappé par l'appelant. */
  intro:     string
  details?:  EmailDetail[]
  cta?:      { label: string; url: string }
  /** Encadré d'information sous le bouton : HTML déjà échappé. */
  notice?:   string
  /** Ligne discrète en bas de carte : HTML déjà échappé. */
  footnote?: string
}

function button(label: string, url: string): string {
  const href = escapeHtml(url)
  // Bouton « bulletproof » : la cellule porte la couleur, Outlook compris.
  return `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px;">
  <tr>
    <td align="center" bgcolor="${C.brand}" style="border-radius:10px;background:${C.brand};">
      <a href="${href}" target="_blank"
         style="display:inline-block;padding:14px 26px;font-family:${FONT};font-size:15px;font-weight:700;line-height:1;color:#ffffff;text-decoration:none;border-radius:10px;">
        ${escapeHtml(label)}&nbsp;&rarr;
      </a>
    </td>
  </tr>
</table>
<p style="margin:14px 0 0;font-size:12px;line-height:1.6;color:${C.faint};">
  Le bouton ne fonctionne pas&nbsp;? Copiez ce lien dans votre navigateur&nbsp;:<br>
  <a href="${href}" style="color:${C.brandInk};word-break:break-all;">${href}</a>
</p>`
}

function detailsTable(rows: EmailDetail[]): string {
  const cells = rows
    .map((r, i) => {
      const border = i < rows.length - 1 ? `border-bottom:1px solid ${C.line};` : ''
      const value = r.href
        ? `<a href="${escapeHtml(r.href)}" style="color:${C.brandInk};text-decoration:none;">${escapeHtml(r.value)}</a>`
        : escapeHtml(r.value)
      return `
  <tr>
    <td style="padding:12px 16px;${border}font-size:13px;line-height:20px;color:${C.faint};width:38%;vertical-align:top;">${escapeHtml(r.label)}</td>
    <td style="padding:12px 16px;${border}font-size:14px;line-height:20px;font-weight:600;color:${C.ink};vertical-align:top;">${value}</td>
  </tr>`
    })
    .join('')

  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
       style="border:1px solid ${C.line};border-radius:12px;border-collapse:separate;margin:0 0 28px;background:${C.surface};">
  ${cells}
</table>`
}

export function renderEmailLayout(p: EmailLayoutInput): string {
  const year = new Date().getFullYear()

  return `<!DOCTYPE html>
<html lang="fr" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${escapeHtml(p.title)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700;800&display=swap" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:${C.page};font-family:${FONT};-webkit-font-smoothing:antialiased;">

<!-- Aperçu boîte de réception -->
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">
  ${escapeHtml(p.preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;
</div>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page};">
<tr><td align="center" style="padding:40px 16px;">

<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;">

  <!-- En-tête : logo + nom, comme la barre du site -->
  <tr><td style="padding:0 4px 24px;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
      <tr>
        <td style="vertical-align:middle;">
          <img src="${EMAIL_BASE_URL}/logo-mark.png" alt="" width="36" height="36"
               style="display:block;border:0;border-radius:10px;" />
        </td>
        <td style="vertical-align:middle;padding-left:10px;font-family:${FONT};font-size:19px;font-weight:800;letter-spacing:-0.4px;color:${C.ink};">
          Flowmerce
        </td>
      </tr>
    </table>
  </td></tr>

  <!-- Carte -->
  <tr><td style="background:${C.surface};border:1px solid ${C.line};border-radius:16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td style="padding:40px 40px 36px;font-family:${FONT};">

        <p style="margin:0 0 8px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.18em;color:${C.brandInk};">
          ${escapeHtml(p.eyebrow)}
        </p>
        <h1 style="margin:0 0 20px;font-size:26px;font-weight:800;line-height:1.25;letter-spacing:-0.5px;color:${C.ink};">
          ${escapeHtml(p.heading)}
        </h1>

        <div style="margin:0 0 28px;font-size:15px;line-height:1.65;color:${C.body};">
          ${p.intro}
        </div>

        ${p.details?.length ? detailsTable(p.details) : ''}
        ${p.cta ? button(p.cta.label, p.cta.url) : ''}

        ${
          p.notice
            ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 0;">
          <tr><td style="background:${C.brandSoft};border-radius:10px;padding:14px 16px;font-size:13px;line-height:1.6;color:${C.brandInk};">
            ${p.notice}
          </td></tr>
        </table>`
            : ''
        }

        ${
          p.footnote
            ? `<p style="margin:28px 0 0;padding-top:20px;border-top:1px solid ${C.line};font-size:13px;line-height:1.6;color:${C.faint};">
          ${p.footnote}
        </p>`
            : ''
        }
      </td></tr>
    </table>
  </td></tr>

  <!-- Pied -->
  <tr><td style="padding:24px 4px 0;font-family:${FONT};font-size:12px;line-height:1.7;color:${C.faint};">
    <strong style="color:${C.body};">Flowmerce</strong> &middot; Conçu pour le commerce algérien<br>
    Une question&nbsp;? Écrivez-nous à
    <a href="mailto:contact@flowmerce-dz.com" style="color:${C.brandInk};text-decoration:none;">contact@flowmerce-dz.com</a><br>
    &copy; ${year} Flowmerce
  </td></tr>

</table>

</td></tr>
</table>
</body>
</html>`
}
