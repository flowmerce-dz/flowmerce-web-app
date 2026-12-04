import { getSessionServer } from "@/lib/getSession";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { getInvitationStatuses } from "@/lib/services/invitation";
import { WaitlistManager, type WaitlistRow } from "@/components/admin/WaitlistManager";

export default async function AdminWaitlistPage() {
  const session = await getSessionServer();
  if (!session) redirect("/auth/login");
  if (session.user?.role !== "ADMIN") redirect("/dashboard");

  const entries = await prisma.waitlistEntry.findMany({ orderBy: { createdAt: "desc" } });

  const userIds  = entries.flatMap((e) => (e.userId ? [e.userId] : []));
  const statuses = await getInvitationStatuses(userIds);

  const rows: WaitlistRow[] = entries.map((e) => ({
    id:          e.id,
    name:        e.name,
    shopName:    e.shopName,
    phone:       e.phone,
    email:       e.email,
    createdAt:   e.createdAt.toISOString(),
    convertedAt: e.convertedAt?.toISOString() ?? null,
    userId:      e.userId,
    invitation:  e.userId ? statuses.get(e.userId) ?? null : null,
  }));

  return <WaitlistManager rows={rows} />;
}
