import {
  authorizeUrl,
  clearToken,
  CUMULUS_PKCE_KEY,
  newPkce,
  type PkcePair,
  readPkce,
  returnedCodeAndState,
  storeToken,
  tokenExchangeBody,
} from "@/lib/odin/cumulus-session";

/**
 * The realm and public client for this console. Both are build-time settings.
 * With no client id the sign-in buttons stay off: the console runs as an observer.
 * An empty value counts as unset, so a blank build variable never points at "".
 */
export const CUMULUS_ISSUER: string =
  import.meta.env.VITE_CUMULUS_ISSUER || "https://id.cumuluscloud.app/realms/cumulus";
export const CUMULUS_CLIENT_ID: string | undefined =
  import.meta.env.VITE_CUMULUS_CLIENT_ID || undefined;

function redirectUri(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

/** Send the person to Cumulus ID to sign in, or to create an ID first. */
export async function beginSignIn(register: boolean): Promise<void> {
  if (!CUMULUS_CLIENT_ID) throw new Error("Cumulus ID sign-in is not configured for this build.");
  const pkce: PkcePair = await newPkce();
  window.sessionStorage.setItem(CUMULUS_PKCE_KEY, JSON.stringify(pkce));
  window.location.assign(
    authorizeUrl({
      issuer: CUMULUS_ISSUER,
      clientId: CUMULUS_CLIENT_ID,
      redirectUri: redirectUri(),
      pkce,
      register,
    }),
  );
}

/**
 * If this load is the return from Cumulus ID, trade the code for a token and
 * keep it for this tab. Returns true when a token was stored. The URL is cleaned
 * either way so the code cannot be replayed from history. Any failure (a missing
 * or corrupt saved PKCE entry, a state mismatch, a refused or unreachable token
 * exchange) returns false and leaves the console signed out.
 */
export async function finishSignInIfReturning(): Promise<boolean> {
  const returned = returnedCodeAndState(window.location.search);
  if (!returned || !CUMULUS_CLIENT_ID) return false;
  window.history.replaceState(null, "", window.location.pathname);
  const pkce = readPkce(window.sessionStorage.getItem(CUMULUS_PKCE_KEY));
  window.sessionStorage.removeItem(CUMULUS_PKCE_KEY);
  if (!pkce || pkce.state !== returned.state) return false;
  try {
    const response = await fetch(`${CUMULUS_ISSUER}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: tokenExchangeBody({
        clientId: CUMULUS_CLIENT_ID,
        redirectUri: redirectUri(),
        code: returned.code,
        verifier: pkce.verifier,
      }),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { access_token?: unknown };
    if (typeof body.access_token !== "string") return false;
    return storeToken(window.sessionStorage, body.access_token, Math.floor(Date.now() / 1000)) !== null;
  } catch {
    return false;
  }
}

/** Forget the token in this tab. The Cumulus ID session itself is left alone. */
export function signOutOfConsole(): void {
  clearToken(window.sessionStorage);
}
