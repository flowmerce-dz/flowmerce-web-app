"use server";

// Candidatures partenaires (admin).
// Rôle relu en base à chaque action : un jeton de session obsolète ne suffit pas.

import { revalidatePath } from "next/cache";
import type { PartnerApplicationStatus } from "@prisma/client";
import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { log } from "@/lib/logger";
import { PARTNER_PROGRAM_ENABLED } from "@/lib/partner-program";

async function requireAdmin(): Promise<{ id: string } | null> {
  const session = await getSessionServer();
  const id = session?.user?.id;
  if (!id) return null;
  const user = await prisma.user.findUnique({ where: { id }, select: { role: true } });
  return user?.role === "ADMIN" ? { id } : null;
}

// L'acceptation crée la plateforme partenaire : elle a sa propre action.
const SETTABLE: PartnerApplicationStatus[] = ["NEW", "CONTACTED", "DECLINED"];

export async function updateApplicationAction(formData: FormData): Promise<void> {
  // Programme partenaires masqué (lib/partner-program.ts) : aucune écriture.
  if (!PARTNER_PROGRAM_ENABLED) return;
  const admin = await requireAdmin();
  if (!admin) return;
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "");
  const note = formData.get("adminNote");
  if (!id || id.length > 64) return;

  const data: { status?: PartnerApplicationStatus; adminNote?: string | null } = {};
  if (SETTABLE.includes(status as PartnerApplicationStatus)) data.status = status as PartnerApplicationStatus;
  if (typeof note === "string") data.adminNote = note.trim().slice(0, 4000) || null;
  if (Object.keys(data).length === 0) return;

  try {
    const current = await prisma.partnerApplication.findUnique({ where: { id }, select: { status: true } });
    if (!current) return;
    // Une candidature acceptée ne revient pas en arrière : seule la note change.
    if (current.status === "ACCEPTED") delete data.status;
    if (Object.keys(data).length > 0) await prisma.partnerApplication.update({ where: { id }, data });
  } catch (err) {
    log.error("admin.partner_application.update_failed", { err: err instanceof Error ? err.name : "unknown" });
  }
  revalidatePath("/admin/partenaires/demandes");
  revalidatePath(`/admin/partenaires/demandes/${id}`);
}
