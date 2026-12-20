import { AuthShell, ResetForm } from "@/components/auth/auth-forms";

export const metadata = { title: "Choose a password" };
export const dynamic = "force-dynamic";

// Deploro's confirmation and reset links land here with ?reset_token=...(&verified=1 for a new account).
export default async function Page({ searchParams }: { searchParams: Promise<{ reset_token?: string; verified?: string }> }) {
  const sp = await searchParams;
  const fresh = sp.verified === "1";
  return (
    <AuthShell
      title={fresh ? "Choose a password" : "Reset your password"}
      subtitle={fresh ? "Your email is confirmed. Pick a password to finish setting up your account." : undefined}
    >
      <ResetForm token={sp.reset_token ?? ""} />
    </AuthShell>
  );
}
