import Link from 'next/link'
import { DocsTabs } from '@/components/docs/DocsTabs'

// Documentation des plateformes partenaires. Contenu statique (rendu serveur).
// Chaque route, durée, limite et code d'erreur ci-dessous reflète le code de
// app/api/partners/* et lib/partners/* ; __tests__/docs/partner-docs.test.ts
// vérifie la cohérence des routes et des codes d'erreur.

const BASE = 'https://VOTRE_DOMAINE_FLOWMERCE'

function Code({ code, lang }: { code: string; lang: string }) {
  return (
    <div className="rounded-card overflow-hidden border border-line bg-[#0f1729]">
      <div className="px-4 py-2 bg-[#16203a] border-b border-white/10">
        <span className="text-xs font-mono text-faint">{lang}</span>
      </div>
      <pre className="p-4 text-sm text-slate-200 overflow-x-auto leading-relaxed font-mono whitespace-pre">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function Mono({ children }: { children: React.ReactNode }) {
  return <code className="text-xs font-mono text-brand-ink bg-brand-soft px-1.5 py-0.5 rounded">{children}</code>
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 space-y-4">
      <h2 className="text-xl font-bold text-ink">{title}</h2>
      {children}
    </section>
  )
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-body leading-relaxed">{children}</p>
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-brand-soft border border-brand/30 rounded-card p-4 text-sm text-ink leading-relaxed">
      {children}
    </div>
  )
}

function Warn({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-card p-4 text-sm text-amber-900 leading-relaxed">
      {children}
    </div>
  )
}

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="bg-surface border border-line rounded-card p-5 overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line">
            {head.map((h) => (
              <th key={h} className="text-left text-xs font-semibold text-faint uppercase tracking-wider pb-2 pr-4">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i} className="border-b border-line last:border-0">
              {cells.map((c, j) => (
                <td key={j} className="py-3 pr-4 align-top text-sm text-body">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const BASIC_HEADER = `Authorization: Basic base64(client_id:client_secret)`

const PKCE_NODE = `import { randomBytes, createHash } from 'node:crypto'

// 43 caractères (32 octets en base64url), dans [A-Za-z0-9-._~]
const codeVerifier = randomBytes(32).toString('base64url')

// code_challenge = BASE64URL(SHA-256(code_verifier)), méthode S256
const codeChallenge = createHash('sha256').update(codeVerifier, 'utf8').digest('base64url')

// state : valeur aléatoire propre à cette demande (8 à 256 caractères)
const state = randomBytes(16).toString('base64url')

// Conservez code_verifier et state côté serveur (session, base de données),
// liés au vendeur qui lance la connexion : vous en aurez besoin au retour.`

const CONNECT_CURL = `curl -X POST ${BASE}/api/partners/connect-requests \\
  -u "fmc_xxx:fms_xxx" \\
  -H "Content-Type: application/json" \\
  -d '{
    "email": "vendeur@exemple.dz",
    "name": "Amine Benali",
    "phone": "0555123456",
    "shop_name": "Ma Boutique",
    "external_vendor_id": "boutique-42",
    "redirect_uri": "https://votre-plateforme.dz/flowmerce/callback",
    "state": "etat_aleatoire_xxx",
    "code_challenge": "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    "code_challenge_method": "S256"
  }'`

const CONNECT_RESPONSE = `HTTP/1.1 201 Created
Cache-Control: no-store

{
  "request_token": "fmr_xxx",
  "authorize_url": "${BASE}/connect/authorize?request=fmr_xxx",
  "expires_in": 600
}`

const CALLBACK_EXAMPLE = `# Autorisation accordée
https://votre-plateforme.dz/flowmerce/callback?code=fma_xxx&state=etat_aleatoire_xxx

# Autorisation refusée par le vendeur
https://votre-plateforme.dz/flowmerce/callback?error=access_denied&state=etat_aleatoire_xxx`

const TOKEN_CURL = `curl -X POST ${BASE}/api/partners/token \\
  -u "fmc_xxx:fms_xxx" \\
  -H "Content-Type: application/json" \\
  -d '{
    "code": "fma_xxx",
    "code_verifier": "le_code_verifier_genere_a_letape_pkce",
    "redirect_uri": "https://votre-plateforme.dz/flowmerce/callback",
    "state": "etat_aleatoire_xxx"
  }'`

const TOKEN_RESPONSE = `HTTP/1.1 200 OK
Cache-Control: no-store

{
  "access_key": "flk_xxx",
  "vendor": { "id": "clxxxxxxxx", "status": "PENDING" },
  "link_id": "clxxxxxxxx"
}`

const TICKET_CURL = `curl -X POST ${BASE}/api/partners/login-tickets \\
  -H "Authorization: Bearer flk_xxx"`

const TICKET_RESPONSE = `HTTP/1.1 201 Created
Cache-Control: no-store

{
  "url": "${BASE}/connect/entree?ticket=fmt_xxx",
  "expires_in": 60
}`

const STATUS_CURL = `curl ${BASE}/api/partners/status \\
  -H "Authorization: Bearer flk_xxx"`

const STATUS_RESPONSE = `{
  "partner": { "status": "APPROVED" },
  "vendor": { "id": "clxxxxxxxx", "status": "APPROVED" },
  "link": { "status": "ACTIVE", "linked_at": "2027-01-15T10:30:00.000Z" },
  "free_until": "2027-06-30",
  "return_page": { "url": "${BASE}/r/caba-store", "ready": true }
}`

const REVOKE_CURL = `curl -X POST ${BASE}/api/partners/revoke \\
  -H "Authorization: Bearer flk_xxx"`

const REVOKE_RESPONSE = `{ "revoked": true }`

const ERROR_EXAMPLE = `HTTP/1.1 401 Unauthorized
Cache-Control: no-store

{
  "error": "Identifiants partenaire invalides",
  "code": "invalid_client"
}`

const ERRORS: React.ReactNode[][] = [
  ['401', <Mono key="a">invalid_client</Mono>, 'Authorization: Basic absent, mal formé, client_id inconnu ou secret incorrect (même réponse dans tous les cas).', 'connect-requests, token'],
  ['403', <Mono key="b">partner_not_approved</Mono>, 'La plateforme est en attente ou suspendue.', 'toutes'],
  ['401', <Mono key="c">invalid_key</Mono>, 'Clé absente, inconnue, désactivée, remplacée, ou liaison révoquée.', 'login-tickets, status, revoke'],
  ['403', <Mono key="d">admin_account</Mono>, 'La clé appartient à un compte administrateur Flowmerce.', 'login-tickets, status, revoke'],
  ['400', <Mono key="e">invalid_request</Mono>, 'Corps JSON invalide ou paramètre invalide (le message nomme le champ).', 'connect-requests, token'],
  ['400', <Mono key="f">invalid_redirect_uri</Mono>, 'redirect_uri ne correspond exactement à aucune adresse de retour enregistrée.', 'connect-requests'],
  ['400', <Mono key="g">invalid_grant</Mono>, 'Code inconnu, expiré ou déjà utilisé ; vérificateur PKCE, redirect_uri ou state incorrect ; liaison révoquée.', 'token'],
  ['429', <Mono key="h">rate_limited</Mono>, 'Limite de fréquence atteinte (en-tête Retry-After : 60).', 'toutes'],
  ['503', <Mono key="i">service_unavailable</Mono>, 'Service temporairement indisponible (en-tête Retry-After : 30). Réessayez.', 'toutes'],
]

const LIMITS: React.ReactNode[][] = [
  [<Mono key="a">/api/partners/connect-requests</Mono>, '60 requêtes par minute', 'plateforme'],
  [<Mono key="b">/api/partners/token</Mono>, '30 requêtes par minute', 'plateforme'],
  [<Mono key="c">/api/partners/login-tickets</Mono>, '30 requêtes par minute', 'clé API'],
  [<Mono key="d">/api/partners/status</Mono>, '120 requêtes par minute', 'clé API'],
  [<Mono key="e">/api/partners/revoke</Mono>, '10 requêtes par minute', 'clé API'],
]

export function PartnerDocs() {
  return (
    <>
      <section className="px-4 sm:px-6 pt-28 pb-10 sm:pt-32">
        <div className="max-w-4xl mx-auto">
          <DocsTabs active="partenaires" />
          <h1 className="mt-8 text-4xl sm:text-5xl font-extrabold tracking-[-0.03em] leading-[1.05] text-ink">
            Connecter votre
            <br />
            <span className="text-brand-ink">plateforme à Flowmerce.</span>
          </h1>
          <p className="mt-5 text-[15px] text-body leading-relaxed max-w-xl">
            Guide pour les plateformes e-commerce : le vendeur autorise la connexion sur Flowmerce, votre plateforme
            reçoit sa clé API et peut ensuite ouvrir son tableau de bord sans mot de passe.
          </p>
          <Link
            href="/devenir-partenaire"
            className="mt-6 inline-flex items-center gap-2 rounded-control bg-brand px-5 py-2.5 text-sm font-semibold text-on-brand transition-[background-color,transform] hover:bg-brand-dark active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            Devenir partenaire
          </Link>
        </div>
      </section>

      <div className="max-w-4xl mx-auto px-6 pb-24 space-y-12">
        <Section id="vue-d-ensemble" title="Vue d’ensemble">
          <ol className="list-decimal pl-5 space-y-1 text-sm text-body leading-relaxed">
            <li>Votre serveur prépare une demande de connexion pour le vendeur (<Mono>POST /api/partners/connect-requests</Mono>).</li>
            <li>
              Vous redirigez le vendeur vers <Mono>authorize_url</Mono> (page <Mono>/connect/authorize</Mono> de Flowmerce) : il autorise ou refuse.
              S’il n’a pas encore de compte Flowmerce, il confirme d’abord l’adresse email que vous avez déclarée avec un code reçu
              par email : aucun compte n’est créé sans cette preuve.
            </li>
            <li>Flowmerce le renvoie vers votre adresse de retour avec un <Mono>code</Mono> et votre <Mono>state</Mono>.</li>
            <li>Votre serveur échange le code contre la clé API du vendeur (<Mono>POST /api/partners/token</Mono>).</li>
            <li>Avec cette clé, vous ouvrez son tableau de bord (<Mono>POST /api/partners/login-tickets</Mono>), consultez la liaison (<Mono>GET /api/partners/status</Mono>) ou la révoquez (<Mono>POST /api/partners/revoke</Mono>).</li>
          </ol>
        </Section>

        <Section id="inscription" title="Inscription de la plateforme">
          <P>
            Pour devenir partenaire, envoyez votre candidature depuis la page{' '}
            <Link href="/devenir-partenaire" className="text-brand-ink font-semibold underline">Devenir partenaire</Link>.
            Une fois la candidature acceptée, vous recevez par email un lien d’activation (valable 72 heures) : vous y
            choisissez le mot de passe de votre{' '}
            <Link href="/espace-partenaire" className="text-brand-ink font-semibold underline">espace partenaire</Link>,
            où figurent votre <Mono>client_id</Mono> et la génération du secret. La plateforme démarre au statut « en attente » et ne peut
            rien appeler tant qu’elle n’est pas validée ; une plateforme suspendue est de nouveau refusée
            (<Mono>partner_not_approved</Mono>).
          </P>
          <P>
            Vous communiquez à Flowmerce vos adresses de retour. Elles sont comparées <strong>à l’identique</strong>,
            caractère par caractère : pas de joker, pas de fragment (<Mono>#</Mono>), pas d’identifiants dans l’URL. Le
            HTTPS est obligatoire ; <Mono>http://localhost</Mono> et <Mono>http://127.0.0.1</Mono> ne sont acceptés
            qu’en environnement de développement.
          </P>
        </Section>

        <Section id="identifiants" title="Identifiants">
          <Table
            head={['Identifiant', 'Format', 'Usage']}
            rows={[
              [<Mono key="1">client_id</Mono>, <Mono key="1b">fmc_…</Mono>, 'Identifie votre plateforme. Non secret.'],
              [<Mono key="2">client_secret</Mono>, <Mono key="2b">fms_…</Mono>, 'Secret de votre plateforme, à garder côté serveur uniquement.'],
            ]}
          />
          <Warn>
            Vous générez vous-même le <Mono>client_secret</Mono> dans votre{' '}
            <Link href="/espace-partenaire" className="font-semibold underline">espace partenaire</Link>, après
            confirmation par un code reçu par email. Il n’est affiché qu’<strong>une seule fois</strong> ; ni
            l’administrateur Flowmerce ni aucun email ne le voient passer, et Flowmerce n’en conserve qu’une empreinte.
            En cas de perte ou de doute, générez-en un nouveau depuis votre espace : l’ancien cesse immédiatement de
            fonctionner.
          </Warn>
        </Section>

        <Section id="authentification" title="Authentification serveur à serveur">
          <P>
            <Mono>connect-requests</Mono> et <Mono>token</Mono> s’authentifient avec vos identifiants, en HTTP Basic :
          </P>
          <Code lang="en-tête HTTP" code={BASIC_HEADER} />
          <P>
            Les routes <Mono>login-tickets</Mono>, <Mono>status</Mono> et <Mono>revoke</Mono> s’authentifient avec la{' '}
            <strong>clé API du vendeur</strong> : <Mono>Authorization: Bearer flk_xxx</Mono>, ou l’en-tête{' '}
            <Mono>x-api-key</Mono>. Tous les appels partent de votre serveur, jamais d’un navigateur.
          </P>
        </Section>

        <Section id="demande" title="Préparer une demande de connexion">
          <P>
            <Mono>POST /api/partners/connect-requests</Mono> : authentification Basic, corps JSON. Tous les champs sont
            requis.
          </P>
          <Table
            head={['Champ', 'Règle']}
            rows={[
              [<Mono key="1">email</Mono>, 'E-mail du vendeur (valide ; mis en minuscules).'],
              [<Mono key="2">name</Mono>, 'Nom du vendeur, 1 à 120 caractères.'],
              [<Mono key="3">phone</Mono>, 'Téléphone, 1 à 40 caractères, conservé tel que vous l’envoyez.'],
              [<Mono key="4">shop_name</Mono>, 'Nom de la boutique, 1 à 120 caractères.'],
              [<Mono key="5">external_vendor_id</Mono>, 'Identifiant du vendeur chez vous, 1 à 128 caractères. Un identifiant déjà lié à un autre vendeur est refusé lors de l’autorisation, comme une deuxième boutique pour un vendeur déjà lié.'],
              [<Mono key="6">redirect_uri</Mono>, 'L’une de vos adresses de retour enregistrées, à l’identique.'],
              [<Mono key="7">state</Mono>, '8 à 256 caractères, aléatoire, renvoyé tel quel au retour.'],
              [<Mono key="8">code_challenge</Mono>, '43 caractères base64url (voir PKCE).'],
              [<Mono key="9">code_challenge_method</Mono>, <>Uniquement <Mono>S256</Mono>.</>],
            ]}
          />
          <Code lang="cURL" code={CONNECT_CURL} />
          <Code lang="Réponse" code={CONNECT_RESPONSE} />
          <P>
            La demande est valable <strong>10 minutes</strong> (<Mono>expires_in</Mono> : 600 secondes) et ne sert
            qu’une fois. L’e-mail, le nom, le téléphone et le nom de boutique servent à créer le compte du vendeur s’il
            n’en a pas encore.
          </P>
        </Section>

        <Section id="pkce" title="PKCE (S256 uniquement)">
          <P>
            Avant chaque demande, générez un <Mono>code_verifier</Mono> (43 à 128 caractères parmi{' '}
            <Mono>A-Z a-z 0-9 - . _ ~</Mono>) et envoyez son empreinte SHA-256 en base64url comme{' '}
            <Mono>code_challenge</Mono>. La méthode <Mono>plain</Mono> n’existe pas.
          </P>
          <Code lang="Node.js" code={PKCE_NODE} />
        </Section>

        <Section id="redirection" title="Rediriger le vendeur">
          <P>
            Redirigez le navigateur du vendeur vers l’<Mono>authorize_url</Mono> reçue (page{' '}
            <Mono>/connect/authorize</Mono>). Le vendeur y voit votre plateforme, prouve son identité si besoin
            (connexion, code reçu par e-mail ou création de compte) puis autorise ou refuse.
          </P>
        </Section>

        <Section id="retour" title="Retour d’autorisation">
          <P>
            Flowmerce redirige le vendeur vers votre <Mono>redirect_uri</Mono>. Si votre adresse contenait déjà des
            paramètres, ils sont conservés (leur encodage peut toutefois être réécrit).
          </P>
          <Code lang="Redirections" code={CALLBACK_EXAMPLE} />
          <ul className="list-disc pl-5 space-y-1 text-sm text-body leading-relaxed">
            <li>Le <Mono>code</Mono> (<Mono>fma_…</Mono>) est valable <strong>60 secondes</strong> et à usage unique.</li>
            <li>En cas de refus : <Mono>error=access_denied</Mono>, sans code.</li>
            <li>
              <strong>Vérifiez que <Mono>state</Mono> est identique</strong> à celui que vous avez émis pour ce vendeur
              avant tout échange ; sinon, ignorez la requête.
            </li>
          </ul>
        </Section>

        <Section id="echange" title="Échanger le code contre la clé API">
          <P>
            <Mono>POST /api/partners/token</Mono> : authentification Basic, corps JSON avec <Mono>code</Mono>,{' '}
            <Mono>code_verifier</Mono>, <Mono>redirect_uri</Mono> (identique à celle de la demande) et{' '}
            <Mono>state</Mono>.
          </P>
          <Code lang="cURL" code={TOKEN_CURL} />
          <Code lang="Réponse" code={TOKEN_RESPONSE} />
          <ul className="list-disc pl-5 space-y-1 text-sm text-body leading-relaxed">
            <li>
              <Mono>access_key</Mono> : la clé API du vendeur ; <Mono>vendor.status</Mono> : <Mono>PENDING</Mono>,{' '}
              <Mono>APPROVED</Mono>, <Mono>REJECTED</Mono> ou <Mono>DOCUMENTS_REQUESTED</Mono> ;{' '}
              <Mono>link_id</Mono> : identifiant de la liaison.
            </li>
            <li>
              Toute erreur renvoie <Mono>invalid_grant</Mono>. Ne réessayez pas avec le même code : une erreur sur{' '}
              <Mono>code_verifier</Mono>, <Mono>redirect_uri</Mono> ou <Mono>state</Mono> le <strong>consomme définitivement</strong> ;
              relancez une demande de connexion.
            </li>
            <li>
              Rejouer un code déjà utilisé échoue et <strong>désactive la clé émise avec ce code</strong>.
            </li>
          </ul>
        </Section>

        <Section id="conserver" title="Conserver la clé">
          <Warn>
            Stockez <Mono>access_key</Mono> côté serveur uniquement et ne l’exposez jamais dans le navigateur. C’est la
            clé <strong>du vendeur</strong>, distincte de votre <Mono>client_secret</Mono> : elle ne sert qu’à ce
            vendeur. Flowmerce ne peut pas vous la redonner ; en cas de perte, relancez une autorisation.
          </Warn>
        </Section>

        <Section id="ticket" title="Ouvrir le tableau de bord du vendeur">
          <P>
            <Mono>POST /api/partners/login-tickets</Mono> avec la clé du vendeur renvoie une URL de connexion sans mot
            de passe.
          </P>
          <Code lang="cURL" code={TICKET_CURL} />
          <Code lang="Réponse" code={TICKET_RESPONSE} />
          <P>
            L’URL (<Mono>/connect/entree?ticket=fmt_…</Mono>) est valable <strong>60 secondes</strong> et à usage
            unique : <strong>redirigez le vendeur immédiatement</strong>, créez un ticket à chaque ouverture et ne le
            stockez pas. Si le ticket est expiré, déjà utilisé ou révoqué, le vendeur arrive sur une page d’erreur.
          </P>
          <P>
            La session ainsi ouverte dure <strong>12 heures au plus</strong>, puis le vendeur la rouvre depuis votre
            plateforme. Si plusieurs personnes utilisent la boutique chez vous, c’est à vous de choisir lesquelles
            peuvent ouvrir Flowmerce : un ticket donne accès à tout le compte du vendeur.
          </P>
        </Section>

        <Section id="deja-lie" title="Vendeur déjà lié">
          <P>
            Un vendeur Flowmerce est relié à <strong>une seule boutique par plateforme</strong>. S’il est déjà lié avec un
            autre <Mono>external_vendor_id</Mono>, l’autorisation est refusée sur la page Flowmerce : il doit d’abord
            déconnecter la première boutique (<Mono>/api/partners/revoke</Mono>, ou page « Applications » de Flowmerce).
          </P>
          <Note>
            <strong>Recommandé :</strong> si vous détenez déjà la clé du vendeur et que la liaison est active, ne
            relancez pas d’autorisation : créez directement un ticket de connexion.
          </Note>
          <Warn>
            L’ancienne clé reste valable jusqu’à l’échange du nouveau code sur <Mono>/api/partners/token</Mono>. Cet échange
            <strong> remplace la clé</strong> : l’ancienne est alors désactivée, et les liens de retour créés avec elle
            cessent de fonctionner. Un vendeur n’a qu’une clé active par plateforme.
          </Warn>
        </Section>

        <Section id="statut" title="Statut de la liaison">
          <P>
            <Mono>GET /api/partners/status</Mono> avec la clé du vendeur.
          </P>
          <Code lang="cURL" code={STATUS_CURL} />
          <Code lang="Réponse" code={STATUS_RESPONSE} />
          <P>
            <Mono>partner.status</Mono> : <Mono>APPROVED</Mono> (les autres états sont refusés avec{' '}
            <Mono>partner_not_approved</Mono>). <Mono>vendor.status</Mono> : statut de validation du vendeur ; un vendeur
            en attente obtient quand même une réponse. <Mono>link.status</Mono> : <Mono>ACTIVE</Mono>.{' '}
            <Mono>free_until</Mono> : date (AAAA-MM-JJ) jusqu’à laquelle la connexion est gratuite, ou{' '}
            <Mono>null</Mono> si aucune date n’est définie.
          </P>
          <P>
            <Mono>return_page</Mono> : page de retours publique du vendeur, que ses clients ouvrent sans compte.{' '}
            <Mono>url</Mono> : son adresse absolue, à afficher au vendeur pour qu’il la place sur sa boutique.{' '}
            <Mono>ready</Mono> : <Mono>true</Mono> si la page accepte des demandes (compte approuvé et au moins une société
            de livraison active) ; <Mono>false</Mono> sinon, la page indique alors aux clients que les retours en ligne ne
            sont pas disponibles. <Mono>return_page</Mono> vaut <Mono>null</Mono> si l’adresse ne peut pas être calculée
            ; le reste de la réponse est inchangé.
          </P>
        </Section>

        <Section id="revocation" title="Révocation">
          <P>
            <Mono>POST /api/partners/revoke</Mono> avec la clé du vendeur, sans corps : la liaison est déterminée par la
            clé. La liaison est révoquée et la clé désactivée.
          </P>
          <Code lang="cURL" code={REVOKE_CURL} />
          <Code lang="Réponse" code={REVOKE_RESPONSE} />
          <P>
            Le vendeur peut aussi se déconnecter lui-même depuis la page « Applications » de son tableau de bord. Après
            révocation, la clé répond <Mono>invalid_key</Mono> ; pour reconnecter le vendeur, relancez une autorisation.
          </P>
        </Section>

        <Section id="api-retours" title="Utiliser la clé avec les API de retours">
          <P>
            La clé du vendeur fonctionne aussi sur les API de retours décrites dans la{' '}
            <Link href="/docs/developpeurs" className="text-brand-ink underline">documentation développeur</Link>, mais
            seulement une fois le vendeur validé par Flowmerce (statut <Mono>APPROVED</Mono>), et tant que votre
            plateforme est elle-même <Mono>APPROVED</Mono> : si elle est suspendue, ces API répondent 403.
          </P>
        </Section>

        <Section id="erreurs" title="Erreurs">
          <P>
            Les routes partenaires répondent <Mono>{'{ "error", "code" }'}</Mono> avec l’en-tête{' '}
            <Mono>Cache-Control: no-store</Mono>. Fiez-vous au <Mono>code</Mono>, pas au message.
          </P>
          <Code lang="Exemple" code={ERROR_EXAMPLE} />
          <Table head={['HTTP', 'Code', 'Signification', 'Routes']} rows={ERRORS} />
        </Section>

        <Section id="limites" title="Limites de fréquence">
          <Table head={['Route', 'Limite', 'Par']} rows={LIMITS} />
          <P>
            Au-delà, la réponse est <Mono>429</Mono> / <Mono>rate_limited</Mono> avec <Mono>Retry-After: 60</Mono>.
          </P>
        </Section>
      </div>
    </>
  )
}
