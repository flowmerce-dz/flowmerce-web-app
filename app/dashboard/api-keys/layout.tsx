// /dashboard/api-keys — fermée aux comptes créés par une plateforme partenaire
// (lib/vendor-integration.ts), y compris par lien direct. La page est un composant
// client : le contrôle se fait ici, côté serveur.
import { redirect } from "next/navigation";
import { getSessionServer } from "@/lib/getSession";
import { vendorIntegration } from "@/lib/vendor-integration";
import { requireTermsAccepted } from "@/lib/terms-guard";

export default async function ApiKeysLayout({ children }: { children: React.ReactNode }) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  await requireTermsAccepted(session.user);
  if (!(await vendorIntegration(session.user.id)).apiKeys) redirect("/dashboard");
  return <>{children}</>;
}
