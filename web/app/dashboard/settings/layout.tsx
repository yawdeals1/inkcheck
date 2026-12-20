import { SettingsShell } from "@/components/dashboard/settings-shell";
import { currentUser } from "@/lib/auth/user";

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  return <SettingsShell isAdmin={user?.role === "admin"}>{children}</SettingsShell>;
}
