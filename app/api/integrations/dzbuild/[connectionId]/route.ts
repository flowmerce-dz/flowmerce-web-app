// DELETE /api/integrations/dzbuild/[connectionId] — déconnecte une boutique du
// marchand connecté. Une boutique d'un autre marchand répond comme une
// boutique inexistante.
//
// Le lien ajouté au menu est retiré d'abord : après, le token n'existe plus.
// Un échec ne bloque pas la déconnexion ; `menuLinkLeft` prévient alors que le
// lien est à retirer à la main.

import { NextResponse } from "next/server";
import { log } from "@/lib/logger";
import { disconnectDzbuildStore } from "@/lib/dzbuild/connections";
import { requireVendorJson } from "@/lib/dzbuild/http";
import { removeMenuLink } from "@/lib/dzbuild/menu-link";

async function menuLinkLeft(vendorId: string, connectionId: string): Promise<boolean> {
  try {
    const removed = await removeMenuLink(vendorId, connectionId);
    return !removed.ok && removed.code !== "not_found";
  } catch (err) {
    log.error("dzbuild.menu_link_error", { err: err instanceof Error ? err.name : "unknown" });
    return true;
  }
}

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  try {
    const access = await requireVendorJson();
    if (!access.ok) return access.response;
    const { connectionId } = await params;

    const linkLeft = await menuLinkLeft(access.vendorId, connectionId);
    if (!(await disconnectDzbuildStore(access.vendorId, connectionId)))
      return NextResponse.json({ error: "Boutique introuvable" }, { status: 404 });
    return NextResponse.json({ success: true, menuLinkLeft: linkLeft });
  } catch (err) {
    log.error("dzbuild.disconnect_error", { err: err instanceof Error ? err.name : "unknown" });
    return NextResponse.json({ error: "Une erreur est survenue. Réessayez." }, { status: 500 });
  }
}
