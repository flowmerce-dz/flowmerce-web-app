// La page est un composant client : l'accord sur les conditions d'utilisation
// se vérifie ici, côté serveur.
import { redirect } from "next/navigation";
import { getSessionServer } from "@/lib/getSession";
import { requireTermsAccepted } from "@/lib/terms-guard";

export default async function ReturnPolicyLayout({ children }: { children: React.ReactNode }) {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  await requireTermsAccepted(session.user);
  return <>{children}</>;
}
