import { AuthShell, LoginForm } from "@/components/auth/auth-forms";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const sp = await searchParams;
  const notice = sp.error === "unavailable" ? "The sign-in service did not answer. Try again in a minute." : undefined;
  return (
    <AuthShell title="Sign in" subtitle="AI detection, humanizing and writing feedback.">
      <LoginForm next={sp.next} notice={notice} />
    </AuthShell>
  );
}
