// Inkcheck has no publik: sign-in is Deploro Auth with an invite list (middleware.ts), and the language model is
// each person's OpenCode Go key. The publik "hosted" code paths stay off; the app runs its "local" paths.

/** Always false in Inkcheck. */
export function isHosted(): boolean {
  return false;
}
