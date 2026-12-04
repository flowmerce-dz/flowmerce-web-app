import { redirect } from "next/navigation";

/**
 * Inscription publique fermée : les marchands rejoignent la liste d'attente et
 * un administrateur crée leur compte (voir app/api/vendors/register/route.ts).
 */
export default function RegisterPage() {
  redirect("/liste-attente");
}
