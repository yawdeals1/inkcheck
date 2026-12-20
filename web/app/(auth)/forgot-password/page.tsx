import { AuthShell, ForgotForm } from "@/components/auth/auth-forms";

export const metadata = { title: "Reset password" };

export default function Page() {
  return (
    <AuthShell title="Reset your password" subtitle="We'll email you a link to choose a new one.">
      <ForgotForm />
    </AuthShell>
  );
}
