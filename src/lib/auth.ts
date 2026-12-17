// Shared-passcode access. If APP_PASSCODE is unset, the app is open (local development only).
export const AUTH_COOKIE = "mm_session";

export async function sessionToken(passcode: string) {
  const data = new TextEncoder().encode(`meeting-minutes:${passcode}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
