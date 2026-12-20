import { redirect } from "next/navigation";

// Inkcheck has no plans: the old subscription page now points at the AI model settings.
export default function Page() {
  redirect("/dashboard/settings/ai");
}
