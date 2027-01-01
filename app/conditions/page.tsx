import type { Metadata } from "next";
import Link from "next/link";
import { LEGAL_LINK, LegalList, LegalPage, type LegalSection } from "@/components/legal/LegalPage";
import { CONTACT } from "@/lib/contact";
import { PRIVACY_PATH, TERMS_PATH, pageMetadata } from "@/lib/seo";
import { TERMS_UPDATED_AT } from "@/lib/terms";

export const metadata: Metadata = pageMetadata({
  title: "Conditions d’utilisation",
  description:
    "Les règles que les marchands acceptent pour utiliser Flowmerce : compte, prix, colis refusés, score de risque et données des clients.",
  path: TERMS_PATH,
});

// Toute modification du texte change TERMS_UPDATED_AT (lib/terms.ts), ce qui
// redemande l'accord à tous les marchands.
const SECTIONS: LegalSection[] = [
  {
    id: "service",
    title: "1. Le service",
    body: (
      <>
        <p>Flowmerce est exploité par Salim Fardeheb, auto-entrepreneur, Oran, Algérie.</p>
        <p>
          Flowmerce vous aide à recevoir les réclamations de vos clients, à prendre vos décisions, à
          organiser les échanges, retours, remboursements et réparations, et à signaler les colis
          refusés.
        </p>
        <p>
          Flowmerce est en phase de test. Certaines fonctions peuvent changer, s’interrompre ou
          contenir des erreurs.
        </p>
      </>
    ),
  },
  {
    id: "compte",
    title: "2. Votre compte",
    body: (
      <LegalList
        items={[
          "Vous donnez des informations exactes et vous les tenez à jour.",
          "Nous vérifions et validons chaque compte. Nous pouvons demander des documents ou refuser une demande.",
          "Vous gardez vos mots de passe et vos clés pour vous. Prévenez-nous vite si quelqu’un d’autre y a accès.",
        ]}
      />
    ),
  },
  {
    id: "prix",
    title: "3. Prix",
    body: (
      <p>
        Flowmerce est gratuit pendant la phase de test. Si une offre payante arrive, vous serez
        prévenu au moins 30 jours avant. Rien ne vous sera facturé sans votre accord.
      </p>
    ),
  },
  {
    id: "decisions",
    title: "4. Vos décisions et vos colis",
    body: (
      <LegalList
        items={[
          "Votre politique de retour doit respecter la loi.",
          "Vous êtes responsable des décisions prises sur les réclamations de vos clients, y compris des règles automatiques que vous activez.",
          "Quand vous confirmez un échange, un retour ou un renvoi, Flowmerce peut créer un colis chez votre société de livraison. Vous payez les frais selon votre contrat avec elle.",
          "Flowmerce ne rembourse pas vos clients à votre place.",
        ]}
      />
    ),
  },
  {
    id: "colis-refuses",
    title: "5. Colis refusés",
    body: (
      <LegalList
        items={[
          "Vous signalez seulement des refus réels, avec le bon motif.",
          "Avant de répondre « Oui » au partage, vous obtenez l’accord du client, par téléphone ou par message. Sans accord, vous répondez « Non ».",
          "Si vous vous trompez, vous annulez le signalement.",
          "Si un client conteste, vous répondez à nos questions et vous nous donnez les preuves que vous avez. Sans réponse, nous pouvons annuler le signalement.",
        ]}
      />
    ),
  },
  {
    id: "score",
    title: "6. Score de risque",
    body: (
      <>
        <p>Le score est une aide. Il peut être incomplet et ne prouve pas une fraude.</p>
        <p>
          Vous ne refusez pas un client, une commande ou une réclamation uniquement à cause de ce
          score. Vous ne le publiez pas et vous ne le transmettez à personne.
        </p>
      </>
    ),
  },
  {
    id: "donnees",
    title: "7. Données de vos clients",
    body: (
      <>
        <LegalList
          items={[
            "Vous êtes responsable des données de vos clients. Pour leurs réclamations, Flowmerce les traite pour vous, afin de fournir le service.",
            "Flowmerce est responsable du score partagé entre boutiques.",
            "Vous informez vos clients que votre boutique utilise Flowmerce.",
            "Vous utilisez les données affichées dans Flowmerce seulement pour gérer vos commandes, vos retours et vos colis refusés.",
            "Si un client nous demande de voir, corriger ou effacer ses données, vous nous aidez à lui répondre.",
          ]}
        />
        <p>
          Le détail est dans notre{" "}
          <Link href={PRIVACY_PATH} className={LEGAL_LINK}>politique de confidentialité</Link>.
        </p>
      </>
    ),
  },
  {
    id: "interdits",
    title: "8. Ce qui est interdit",
    body: (
      <LegalList
        items={[
          "Faire de faux signalements ou de fausses réclamations.",
          "Essayer de voir les données d’une autre boutique.",
          "Contourner les limites ou la sécurité du service.",
          "Revendre ou copier les données obtenues avec Flowmerce.",
        ]}
      />
    ),
  },
  {
    id: "suspension",
    title: "9. Suspension",
    body: (
      <>
        <p>
          Nous pouvons suspendre un compte qui ne respecte pas ces conditions, après vous avoir
          prévenu.
        </p>
        <p>
          Nous pouvons le faire sans préavis en cas de faux signalements répétés, de fraude ou de
          risque pour les données. Vous pouvez nous écrire pour contester.
        </p>
      </>
    ),
  },
  {
    id: "responsabilite",
    title: "10. Responsabilité",
    body: (
      <>
        <p>
          Nous faisons de notre mieux pour que Flowmerce fonctionne bien, sans garantir qu’il soit
          toujours disponible ou sans erreur.
        </p>
        <p>
          Dans les limites permises par la loi, nous ne sommes pas responsables de vos décisions, des
          retards ou des frais de vos sociétés de livraison, ni d’une panne de Shopify, YouCan,
          WooCommerce ou d’un autre service extérieur.
        </p>
      </>
    ),
  },
  {
    id: "fermeture",
    title: "11. Fermer votre compte",
    body: (
      <p>
        Vous pouvez fermer votre compte à tout moment en écrivant à{" "}
        <a href={`mailto:${CONTACT.email}`} className={`break-words ${LEGAL_LINK}`}>{CONTACT.email}</a>.
        Vos données sont ensuite gardées pendant la durée indiquée dans la{" "}
        <Link href={PRIVACY_PATH} className={LEGAL_LINK}>politique de confidentialité</Link>.
      </p>
    ),
  },
  {
    id: "modifications",
    title: "12. Modifications",
    body: (
      <p>
        Si ces conditions changent, nous vous prévenons au moins 15 jours avant, sauf urgence liée à
        la loi ou à la sécurité. Vous devrez accepter la nouvelle version pour continuer à utiliser le
        dashboard.
      </p>
    ),
  },
  {
    id: "loi",
    title: "13. Loi applicable",
    body: (
      <p>
        Ces conditions suivent le droit algérien. En cas de désaccord, nous cherchons d’abord une
        solution ensemble.
      </p>
    ),
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Conditions d’utilisation"
      updatedAt={TERMS_UPDATED_AT}
      intro="Ces conditions s’appliquent aux marchands qui utilisent Flowmerce. En les acceptant, vous vous engagez à les respecter."
      sections={SECTIONS}
      related={{ label: "Politique de confidentialité", href: PRIVACY_PATH }}
    />
  );
}
