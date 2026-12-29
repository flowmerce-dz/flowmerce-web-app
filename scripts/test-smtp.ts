// scripts/test-smtp.ts — Flowmerce
//
// Vérifie la configuration SMTP hors de l'application : transporter.verify(),
// puis envoi d'un email de test. Utilise exactement la même validation et les
// mêmes options de transport que lib/email.ts.
//
// Usage (Node ≥ 23.6, TypeScript exécuté nativement) :
//   node --env-file=.env.local scripts/test-smtp.ts [destinataire]
//
// N'affiche jamais la valeur de SMTP_USER, SMTP_PASS ni MAIL_FROM.

import nodemailer from 'nodemailer'
import { describeSmtpEnv, readSmtpConfig, REPLY_TO_ADDRESS, smtpTransportOptions } from '../lib/smtp-config.ts'

const DEFAULT_TO = 'contact@flowmerce-dz.com'

async function main(): Promise<number> {
  const to = process.argv[2] ?? DEFAULT_TO

  console.log('Configuration SMTP :')
  for (const [name, state] of Object.entries(describeSmtpEnv())) {
    console.log(`  ${name.padEnd(9)} : ${state}`)
  }

  const result = readSmtpConfig()
  if (!result.ok) {
    console.error('\n✗ Configuration invalide :')
    for (const p of result.problems) console.error(`  • ${p}`)
    return 1
  }

  const transporter = nodemailer.createTransport(smtpTransportOptions(result.config))

  try {
    await transporter.verify()
    console.log(`\n✓ transporter.verify() : connexion et authentification OK (${result.config.host}:${result.config.port})`)
  } catch (err) {
    console.error(`\n✗ transporter.verify() a échoué : ${String(err)}`)
    return 1
  }

  try {
    const info = await transporter.sendMail({
      from:    result.config.from,
      to,
      replyTo: REPLY_TO_ADDRESS,
      subject: 'Test SMTP — Flowmerce',
      text:    `Email de test envoyé par scripts/test-smtp.ts le ${new Date().toISOString()}.`,
    })
    console.log(`✓ Email de test envoyé à ${to}`)
    console.log(`  messageId : ${info.messageId}`)
    console.log(`  accepté   : ${info.accepted.length} — rejeté : ${info.rejected.length}`)
    return info.rejected.length === 0 ? 0 : 1
  } catch (err) {
    console.error(`✗ Envoi échoué : ${String(err)}`)
    return 1
  } finally {
    transporter.close()
  }
}

main().then((code) => process.exit(code))
