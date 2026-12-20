import { AuthShell } from "@/components/auth/auth-forms";
import { buttonClass } from "@/components/ui/button";
import { signOut } from "@/lib/auth/actions";

export const metadata = { title: "No access" };

export default function Page() {
  return (
    <AuthShell title="No access" subtitle="This account isn't on the Inkcheck invite list. Ask the person who runs Inkcheck to invite you.">
      <form action={signOut}>
        <button type="submit" className={buttonClass("white", "lg", "w-full")}>Sign out</button>
      </form>
    </AuthShell>
  );
}
