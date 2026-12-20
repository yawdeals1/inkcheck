import { MembersSettings, type MemberRow } from "@/components/dashboard/settings-members";
import { studioList } from "@/lib/auth/studio";
import { requireAdmin } from "@/lib/auth/user";

export const metadata = { title: "Members" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const admin = await requireAdmin();
  const rows = await studioList<MemberRow>("inkcheck_access", { order: "created_at.asc", limit: 1000 });
  return <MembersSettings members={rows} me={admin.email} />;
}
