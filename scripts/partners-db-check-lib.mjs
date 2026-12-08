// Fonctions sûres de scripts/partners-db-check.mjs, séparées pour être
// testées sans connexion à une base (__tests__/scripts/partners-db-check-lib.test.ts).

export const CHECK_DB = 'flowmerce_partners_check'
export const MARKER = 'flowmerce partners-db-check (temporaire)'

/** Hôtes acceptés sans --allow-remote. `[::1]` : forme de URL.hostname. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export function isLocalHost(host) {
  return LOCAL_HOSTS.has(String(host).toLowerCase())
}

/**
 * Charge l'environnement en mode développement (`dev = true`) : les fichiers
 * `.env.production*` ne sont jamais lus. Renvoie DATABASE_URL (ou undefined).
 */
export function loadDatabaseUrl(root, loadEnvConfig) {
  loadEnvConfig(root, true, { info() {}, error() {} })
  return process.env.DATABASE_URL
}

/**
 * Refuse un serveur distant sauf `--allow-remote`. Contrôle aussi les
 * paramètres `host`/`hostaddr` de l'URL, que le pilote pg préfère au nom
 * d'hôte (socket Unix comprise : refusée elle aussi sans --allow-remote).
 * Le message ne contient jamais l'URL (identifiants).
 */
export function checkServerIsLocal(url, allowRemote) {
  if (allowRemote) return { ok: true }
  const hosts = [url.hostname, ...url.searchParams.getAll('host'), ...url.searchParams.getAll('hostaddr')]
    .flatMap((h) => h.split(','))
  const remote = hosts.filter((h) => !isLocalHost(h))
  if (remote.length === 0) return { ok: true }
  return {
    ok: false,
    message:
      'DATABASE_URL ne désigne pas un serveur local (localhost, 127.0.0.1 ou ::1) : refus. '
      + 'Relancez avec --allow-remote pour l\'accepter explicitement.',
  }
}

/** URL de la base temporaire sur le même serveur. Erreur si incohérente. */
export function buildCheckUrl(mainUrlRaw) {
  const main = new URL(mainUrlRaw)
  const check = new URL(mainUrlRaw)
  check.pathname = `/${CHECK_DB}`
  const dbName = decodeURIComponent(check.pathname.slice(1))
  if (dbName !== CHECK_DB) return { ok: false, message: 'nom de base calculé inattendu : refus.' }
  if (decodeURIComponent(main.pathname.slice(1)) === CHECK_DB) {
    return { ok: false, message: 'DATABASE_URL pointe déjà sur la base de vérification : refus.' }
  }
  return { ok: true, main, check }
}

/**
 * Crée la base temporaire et pose son marqueur, de façon atomique : si le
 * marqueur ne peut pas être posé, la base tout juste créée (donc la nôtre)
 * est supprimée — on ne laisse jamais une base sans marqueur, que --drop-only
 * refuserait ensuite de supprimer.
 * `admin` : client pg connecté au serveur (méthode `query`).
 * Résultat : { ok: true } | { ok: false, exitCode, message }.
 */
export async function createMarkedDatabase(admin, describeError = (e) => e?.message ?? String(e)) {
  const { rows } = await admin.query(
    `SELECT d.datname, shobj_description(d.oid, 'pg_database') AS comment
       FROM pg_database d WHERE d.datname = $1`,
    [CHECK_DB],
  )
  if (rows.length > 0) {
    return {
      ok: false,
      exitCode: 2,
      message: `la base ${CHECK_DB} existe déjà — arrêt (rien n'est supprimé). `
        + 'Si elle vient d\'une exécution précédente de ce script : --drop-only.',
    }
  }

  try {
    await admin.query(`CREATE DATABASE "${CHECK_DB}"`)
  } catch (err) {
    return { ok: false, exitCode: 3, message: `BLOCKED : CREATE DATABASE refusé — ${describeError(err)}` }
  }

  try {
    await admin.query(`COMMENT ON DATABASE "${CHECK_DB}" IS '${MARKER}'`)
  } catch (err) {
    // Créée à l'instant par ce script : elle est à nous, on la retire.
    try {
      await admin.query(`DROP DATABASE "${CHECK_DB}"`)
    } catch (dropErr) {
      return {
        ok: false,
        exitCode: 1,
        message: `marqueur non posé (${describeError(err)}) et suppression de ${CHECK_DB} impossible `
          + `(${describeError(dropErr)}) : supprimez-la à la main.`,
      }
    }
    return {
      ok: false,
      exitCode: 1,
      message: `marqueur non posé (${describeError(err)}) : base ${CHECK_DB} supprimée.`,
    }
  }
  return { ok: true }
}
