// DELETE /api/integrations/dzbuild/[connectionId] — déconnecte une boutique du
// marchand connecté. Une boutique d'un autre marchand répond comme une
// boutique inexistante.

import { NextResponse } from "next/server";
import { log } from "@/lib/logger";
import { disconnectDzbuildStore } from "@/lib/dzbuild/connections";
import { requireVendor } from "@/lib/dzbuild/http";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  try {
    const access = await requireVendor();
    if (!access.ok) {
      return access.reason === "signed_out"
        ? NextResponse.json({ error: "Non autorisé" }, { status: 401 })
        : NextResponse.json({ error: "Accès refusé" }, { status: 403 });
    }
    const { connectionId } = await params;
    if (!(await disconnectDzbuildStore(access.vendorId, connectionId)))
      return NextResponse.json({ error: "Boutique introuvable" }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (err) {
    log.error("dzbuild.disconnect_error", { err: err instanceof Error ? err.name : "unknown" });
    return NextResponse.json({ error: "Une erreur est survenue. Réessayez." }, { status: 500 });
  }
}
