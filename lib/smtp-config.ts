// lib/smtp-config.ts — Flowmerce
//
// Lecture et validation de la configuration SMTP, sans dépendance à
// nodemailer : utilisée par lib/email.ts, par instrumentation.ts (contrôle au
// démarrage) et par scripts/test-smtp.ts.
//
// Sans ce contrôle, nodemailer comble les trous en silence : host absent →
// 'localhost', port absent avec secure: true → 465. Une variable manquante en
// production donnait donc « ECONNREFUSED 127.0.0.1:465 », sans nommer la cause.
//
// Aucune fonction de ce module ne renvoie ni ne logue la valeur d'un secret.

import type SMTPTransport from 'nodemailer/lib/smtp-transport'

/**
 * Adresse de réponse de tous les envois : l'expéditeur (MAIL_FROM) est en
 * envoi seul, les réponses partent vers cette boîte.
 */
export const REPLY_TO_ADDRESS = 'contact@flowmerce-dz.com'

export const SMTP_ENV_VARS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM'] as const
type SmtpEnvVar = (typeof SMTP_ENV_VARS)[number]

export interface SmtpConfig {
  host: string
  port: number
  user: string
  pass: string
  from: string
}

export type SmtpConfigResult =
  | { ok: true; config: SmtpConfig }
  | { ok: false; problems: string[] }

type Env = Record<string, string | undefined>

function read(env: Env, name: SmtpEnvVar): string {
  return (env[name] ?? '').trim()
}

/** Valeur collée avec ses guillemets dans un dashboard (ex. "smtp.exemple.com"). */
function isQuoted(v: string): boolean {
  return v.length >= 2 && /^(["']).*\1$/.test(v)
}

export function readSmtpConfig(env: Env = process.env): SmtpConfigResult {
  const problems: string[] = []

  for (const name of SMTP_ENV_VARS) {
    const v = read(env, name)
    if (v === '') {
      problems.push(`${name} non définie`)
    } else if (name !== 'MAIL_FROM' && isQuoted(v)) {
      // MAIL_FROM est exclu : `"Flowmerce" <adresse@domaine>` commence
      // légitimement par un guillemet.
      problems.push(`${name} contient des guillemets autour de la valeur`)
    }
  }

  const rawPort = read(env, 'SMTP_PORT')
  const port = Number(rawPort)
  if (rawPort !== '' && !isQuoted(rawPort) && !(Number.isInteger(port) && port > 0 && port < 65536)) {
    problems.push('SMTP_PORT invalide (entier entre 1 et 65535 attendu)')
  }

  if (problems.length > 0) return { ok: false, problems }

  return {
    ok: true,
    config: {
      host: read(env, 'SMTP_HOST'),
      port,
      user: read(env, 'SMTP_USER'),
      pass: read(env, 'SMTP_PASS'),
      from: read(env, 'MAIL_FROM'),
    },
  }
}

/** Options du transport nodemailer : une seule définition, partagée avec le script de test. */
export function smtpTransportOptions(config: SmtpConfig): SMTPTransport.Options {
  return {
    host:   config.host,
    port:   config.port,
    secure: true,
    auth: {
      user: config.user,
      pass: config.pass,
    },
  }
}

/** État affichable sans risque : le host et le port, et seulement « défini / non défini » pour le reste. */
export function describeSmtpEnv(env: Env = process.env): Record<SmtpEnvVar, string> {
  const state = (name: SmtpEnvVar) => (read(env, name) === '' ? 'non défini' : 'défini')
  return {
    SMTP_HOST: read(env, 'SMTP_HOST') || 'non défini',
    SMTP_PORT: read(env, 'SMTP_PORT') || 'non défini',
    SMTP_USER: state('SMTP_USER'),
    SMTP_PASS: state('SMTP_PASS'),
    MAIL_FROM: state('MAIL_FROM'),
  }
}
