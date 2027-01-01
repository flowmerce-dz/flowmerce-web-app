import type { Metadata } from "next";
import { PRIVACY_PATH, pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { CONTACT } from "@/lib/contact";

// Toute modification du texte change cette date (section 11).
const UPDATED_AT = { iso: "2027-01-01", label: "1er janvier 2027" };

export const metadata: Metadata = pageMetadata({
  title: "Politique de confidentialité",
  description:
    "Quelles données Flowmerce utilise, pourquoi, combien de temps, et comment exercer vos droits.",
  path: PRIVACY_PATH,
});

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

const TEXT_LINK = `font-semibold text-accent underline decoration-1 underline-offset-4 hover:text-accent-hover rounded-control ${FOCUS}`;

const RETENTION = [
  {
    data: "Refus à la livraison",
    duration:
      "12 mois après le dernier signalement qui vous concerne, parmi ceux qui comptent dans votre score",
  },
  { data: "Réclamations", duration: "24 mois après leur clôture" },
  {
    data: "Compte marchand",
    duration: "Tant que le compte est actif, puis 12 mois après sa fermeture",
  },
  { data: "Liste d’attente", duration: "12 mois" },
];

function List({ items }: { items: React.ReactNode[] }) {
  return (
    <ul className="list-disc space-y-2 pl-5 marker:text-muted">
      {items.map((item, i) => (
        <li key={i} className="pl-1">{item}</li>
      ))}
    </ul>
  );
}

function Subtitle({ children }: { children: React.ReactNode }) {
  return <h3 className="pt-4 text-md first:pt-0">{children}</h3>;
}

// Le sommaire et les sections viennent de cette seule liste.
const SECTIONS: { id: string; title: string; body: React.ReactNode }[] = [
  {
    id: "responsable",
    title: "1. Qui est responsable de vos données",
    body: (
      <>
        <p>Flowmerce est exploité par Salim Fardeheb, auto-entrepreneur, Oran, Algérie.</p>
        <List
          items={[
            "Pour votre réclamation, la boutique où vous avez acheté décide de la suite à donner. Flowmerce traite vos données pour elle.",
            "Pour le score de risque partagé entre boutiques, c’est Flowmerce qui est responsable.",
          ]}
        />
        <p>
          Contact :{" "}
          <Link href={CONTACT.formPath} className={TEXT_LINK}>formulaire de contact</Link> ou{" "}
          <a href={`mailto:${CONTACT.email}`} className={`break-words ${TEXT_LINK}`}>{CONTACT.email}</a>.
        </p>
      </>
    ),
  },
  {
    id: "client",
    title: "2. Si vous êtes client d’une boutique",
    body: (
      <>
        <Subtitle>Quand vous faites une réclamation</Subtitle>
        <p>Nous enregistrons :</p>
        <List
          items={[
            "votre nom, votre e-mail et votre téléphone ;",
            "le numéro de commande, le produit, son prix et les dates de commande et de livraison ;",
            "le motif, votre description et la solution demandée ;",
            "le numéro de suivi et les informations du colis données par la société de livraison ;",
            "votre adresse IP, pour limiter les abus ;",
            "si la boutique nous les transmet : votre wilaya, votre âge, votre genre, le mode de paiement et le mode de livraison.",
          ]}
        />
        <p>
          Ces données servent à traiter votre demande, à organiser le retour, l’échange, le
          remboursement ou la réparation, à vous tenir informé et à calculer le score de risque.
          Vous donnez votre accord en cochant la première case du formulaire. Sans cet accord, la
          réclamation ne peut pas être envoyée par Flowmerce, mais vous pouvez toujours contacter
          directement la boutique.
        </p>
        <p>
          Une deuxième case, facultative, nous permet d’utiliser ces informations pour améliorer
          notre outil d’analyse. Si vous ne la cochez pas, votre réclamation est traitée de la même
          façon.
        </p>

        <Subtitle>Quand un colis est refusé ou n’est pas récupéré</Subtitle>
        <p>
          La boutique peut nous signaler votre téléphone ou votre e-mail, le numéro de commande, le
          motif et la date.
        </p>
        <List
          items={[
            "Si vous avez accepté le partage, ce signalement peut compter dans votre score de risque chez les autres boutiques qui utilisent Flowmerce.",
            "Si vous ne l’avez pas accepté, il compte seulement dans la boutique qui l’a fait.",
          ]}
        />
        <p>
          Un refus dû à un colis abîmé, à un mauvais produit ou à un retard n’augmente pas votre
          score.
        </p>
      </>
    ),
  },
  {
    id: "score",
    title: "3. Le score de risque",
    body: (
      <>
        <p>
          Le score est un nombre de 0 à 100. Il tient compte de vos réclamations, de certains colis
          refusés et du nombre de boutiques concernées.
        </p>
        <p>
          Les autres boutiques voient le score, avec le nombre de boutiques, de réclamations et de
          refus pris en compte. Elles ne voient ni le nom de la boutique qui a fait un signalement,
          ni la commande, ni le motif.
        </p>
        <p>
          Le score est une aide pour la boutique. Il ne prouve pas une fraude. La décision sur votre
          réclamation est prise par la boutique selon sa politique de retour. Une demande qui ne
          respecte pas cette politique, par exemple hors délai, peut être refusée automatiquement :
          vous pouvez alors contacter la boutique.
        </p>
      </>
    ),
  },
  {
    id: "marchand",
    title: "4. Si vous êtes marchand",
    body: (
      <>
        <p>
          Nous enregistrons votre nom, votre e-mail, le nom de votre boutique, votre téléphone,
          votre adresse, votre site, votre politique de retour et les documents demandés pour valider
          votre compte. Nous gardons aussi les informations de connexion à vos sociétés de livraison
          et à votre boutique en ligne.
        </p>
        <p>
          Si vous rejoignez la liste d’attente, nous enregistrons votre nom, votre boutique, votre
          téléphone et votre e-mail.
        </p>
        <p>
          Ces données servent à créer et gérer votre compte, à fournir le service et à vous contacter
          à son sujet.
        </p>
      </>
    ),
  },
  {
    id: "visiteur",
    title: "5. Si vous visitez le site",
    body: (
      <>
        <p>
          Nous mesurons la fréquentation du site sans cookie publicitaire et sans vous suivre d’un
          site à l’autre. Nous utilisons seulement les cookies nécessaires à la connexion à votre
          compte ou à la page « Mes retours ».
        </p>
        <p>
          Comme tout site, notre hébergeur peut conserver des journaux techniques, qui contiennent
          par exemple l’adresse IP et la page demandée.
        </p>
        <p>
          Un message envoyé par le formulaire de contact arrive dans notre boîte e-mail. Il n’est pas
          enregistré dans la base de données de Flowmerce.
        </p>
      </>
    ),
  },
  {
    id: "destinataires",
    title: "6. Qui reçoit vos données",
    body: (
      <>
        <List
          items={[
            "La boutique concernée.",
            "La société de livraison, quand un échange, un retour ou un renvoi est organisé.",
            "Nos prestataires techniques : hébergement de la base de données et des documents, hébergement du site et mesure de fréquentation (Vercel), envoi des e-mails (Resend).",
            "Telegram, seulement si vous choisissez de recevoir vos notifications par ce moyen.",
          ]}
        />
        <p>Nous ne vendons pas vos données et nous ne les utilisons pas pour de la publicité.</p>
      </>
    ),
  },
  {
    id: "hebergement",
    title: "7. Hébergement hors d’Algérie",
    body: (
      <p>
        Nos prestataires techniques conservent les données sur des serveurs situés hors d’Algérie.
        Vous pouvez nous demander la liste à jour des prestataires et des pays concernés.
      </p>
    ),
  },
  {
    id: "durees",
    title: "8. Combien de temps nous gardons vos données",
    body: (
      <table aria-labelledby="durees-titre" className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-edge">
            <th scope="col" className="w-2/5 py-3 pr-4 align-bottom font-semibold text-ink">Données</th>
            <th scope="col" className="py-3 align-bottom font-semibold text-ink">Durée</th>
          </tr>
        </thead>
        <tbody>
          {RETENTION.map(({ data, duration }) => (
            <tr key={data} className="border-b border-rule">
              <th scope="row" className="py-4 pr-4 align-top font-semibold text-ink">{data}</th>
              <td className="py-4 align-top">{duration}</td>
            </tr>
          ))}
        </tbody>
      </table>
    ),
  },
  {
    id: "droits",
    title: "9. Vos droits",
    body: (
      <>
        <p>Vous pouvez demander :</p>
        <List
          items={[
            "à savoir quelles données nous avons sur vous ;",
            "à les corriger ou à les effacer ;",
            "à retirer votre accord au partage entre boutiques ;",
            "à contester un refus signalé par une boutique.",
          ]}
        />
        <p>
          Écrivez-nous avec le{" "}
          <Link href={CONTACT.formPath} className={TEXT_LINK}>formulaire de contact</Link> en
          indiquant le numéro de téléphone ou l’e-mail concerné. Nous répondons sous 10 jours,
          gratuitement.
        </p>
        <p>
          Avant de vous communiquer ou d’effacer des données, nous vérifions qu’elles sont bien à
          vous : nous pouvons vous demander un message envoyé depuis le numéro ou l’e-mail concerné.
          Ne nous envoyez pas de pièce d’identité.
        </p>
        <p>
          Vous pouvez aussi vous adresser à l’Autorité nationale de protection des données à
          caractère personnel (ANPDP).
        </p>
      </>
    ),
  },
  {
    id: "securite",
    title: "10. Sécurité",
    body: (
      <p>
        Les échanges avec le site sont chiffrés. L’accès aux données est limité : une boutique ne voit
        que ses propres réclamations et ses propres signalements.
      </p>
    ),
  },
  {
    id: "modifications",
    title: "11. Modifications",
    body: (
      <p>
        Si cette politique change, la nouvelle version est publiée sur cette page avec sa date.
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <div className="site min-h-dvh">
      <SiteHeader />

      <main>
        <section className="bg-paper-2 pt-[calc(var(--nav-height)+var(--section-gap-s))] pb-(--section-gap-s)">
          <div className="frame">
            <h1>Politique de confidentialité</h1>
            <p className="mt-6 text-sm text-muted">
              Dernière mise à jour : <time dateTime={UPDATED_AT.iso}>{UPDATED_AT.label}</time>
            </p>
            <p className="lead mt-4 text-ink-2">
              Flowmerce aide les boutiques en ligne à gérer les retours de produits et les colis
              refusés. Cette page explique quelles données nous utilisons, pourquoi, combien de temps,
              et comment exercer vos droits.
            </p>
          </div>
        </section>

        <div className="frame grid grid-cols-1 gap-y-12 py-(--section-gap-s) lg:grid-cols-12 lg:gap-x-8">
          {/* Défile seul si l'écran est plus bas que le sommaire. */}
          <nav
            aria-labelledby="sommaire"
            className="min-w-0 lg:sticky lg:top-24 lg:col-span-4 lg:max-h-[calc(100dvh-7rem)] lg:self-start lg:overflow-y-auto"
          >
            <h2 id="sommaire" className="text-md">Sommaire</h2>
            <ol className="m-0 mt-3 list-none border-t border-rule p-0">
              {SECTIONS.map((s) => (
                <li key={s.id} className="border-b border-rule">
                  <a
                    href={`#${s.id}`}
                    className={`flex min-h-11 items-center py-2 text-sm leading-snug text-ink-2 transition-colors duration-(--dur-short) hover:text-ink rounded-control focus-visible:-outline-offset-2 ${FOCUS}`}
                  >
                    {s.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          <div className="min-w-0 max-w-[68ch] space-y-14 lg:col-span-7 lg:col-start-6">
            {SECTIONS.map((s) => (
              <section key={s.id} id={s.id} aria-labelledby={`${s.id}-titre`}>
                <h2 id={`${s.id}-titre`} className="text-title">{s.title}</h2>
                <div className="mt-5 space-y-4 text-ink-2">{s.body}</div>
              </section>
            ))}
          </div>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
