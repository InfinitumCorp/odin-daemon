/**
 * Browser side of Cumulus ID sign-in for the ODIN° DAEMON console.
 *
 * Authorization code flow with PKCE (S256) against the Cumulus ID realm. The
 * client is public: there is no client secret in the browser. The access token
 * is kept in sessionStorage for this tab only, and is sent to the server as
 * `Authorization: Bearer`, where it is verified. This module never decides a
 * role; the server does.
 *
 * Pure functions here take their dependencies as arguments so they can be tested
 * without a DOM.
 */

export const CUMULUS_TOKEN_KEY = "odin.cumulus.token";
export const CUMULUS_PKCE_KEY = "odin.cumulus.pkce";

export interface PkcePair {
  verifier: string;
  challenge: string;
  state: string;
}

export interface StoredToken {
  token: string;
  /** Expiry in epoch seconds, read from the token's `exp` claim. */
  exp: number;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const VERIFIER_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A random PKCE verifier of 64 characters from the RFC 7636 unreserved set. */
export function randomVerifier(random: (n: number) => Uint8Array = randomBytes): string {
  const bytes = random(64);
  let out = "";
  for (const byte of bytes) out += VERIFIER_ALPHABET[byte % VERIFIER_ALPHABET.length];
  return out;
}

function randomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/** S256 challenge: base64url(SHA-256(verifier)), per RFC 7636. */
export async function challengeFor(verifier: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64Url(new Uint8Array(digest));
}

/** A fresh verifier, its challenge and an anti-forgery state value. */
export async function newPkce(): Promise<PkcePair> {
  const verifier = randomVerifier();
  return {
    verifier,
    challenge: await challengeFor(verifier),
    state: base64Url(randomBytes(16)),
  };
}

export interface AuthorizeOptions {
  issuer: string;
  clientId: string;
  redirectUri: string;
  pkce: PkcePair;
  /** Send the person to the realm's registration page instead of sign-in. */
  register?: boolean;
}

/** The URL that starts sign-in (or Cumulus ID creation) for this client. */
export function authorizeUrl(options: AuthorizeOptions): string {
  const endpoint = options.register ? "registrations" : "auth";
  const params = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.redirectUri,
    response_type: "code",
    scope: "openid",
    state: options.pkce.state,
    code_challenge: options.pkce.challenge,
    code_challenge_method: "S256",
  });
  return `${options.issuer}/protocol/openid-connect/${endpoint}?${params.toString()}`;
}

/** The form body that exchanges the returned code for a token. */
export function tokenExchangeBody(input: {
  clientId: string;
  redirectUri: string;
  code: string;
  verifier: string;
}): URLSearchParams {
  return new URLSearchParams({
    grant_type: "authorization_code",
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    code: input.code,
    code_verifier: input.verifier,
  });
}

/** Read the `exp` claim of a JWT without verifying it (the server verifies). */
export function expiryOf(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(padded.padEnd(padded.length + ((4 - (padded.length % 4)) % 4), "="));
    const claims = JSON.parse(json) as { exp?: unknown };
    return typeof claims.exp === "number" ? claims.exp : null;
  } catch {
    return null;
  }
}

/** Keep a token only if it is a readable JWT with a future expiry. */
export function storeToken(
  store: KeyValueStore,
  token: string,
  nowSeconds: number,
): StoredToken | null {
  const exp = expiryOf(token);
  if (exp === null || exp <= nowSeconds) {
    store.removeItem(CUMULUS_TOKEN_KEY);
    return null;
  }
  const stored: StoredToken = { token, exp };
  store.setItem(CUMULUS_TOKEN_KEY, JSON.stringify(stored));
  return stored;
}

/** The live token, or null when none is stored or it has expired. */
export function currentToken(
  store: KeyValueStore,
  nowSeconds: number,
): string | null {
  const raw = store.getItem(CUMULUS_TOKEN_KEY);
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as Partial<StoredToken>;
    if (typeof stored.token !== "string" || typeof stored.exp !== "number") return null;
    if (stored.exp <= nowSeconds) {
      store.removeItem(CUMULUS_TOKEN_KEY);
      return null;
    }
    return stored.token;
  } catch {
    store.removeItem(CUMULUS_TOKEN_KEY);
    return null;
  }
}

export function clearToken(store: KeyValueStore): void {
  store.removeItem(CUMULUS_TOKEN_KEY);
}

/**
 * The PKCE pair saved before the redirect to Cumulus ID. Null when it is missing
 * or not the shape this module wrote, so a corrupt entry cannot start a token exchange.
 */
export function readPkce(raw: string | null): PkcePair | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PkcePair>;
    if (
      typeof parsed.verifier === "string" &&
      typeof parsed.challenge === "string" &&
      typeof parsed.state === "string"
    ) {
      return { verifier: parsed.verifier, challenge: parsed.challenge, state: parsed.state };
    }
  } catch {
    // fall through: a corrupt entry is treated as no entry
  }
  return null;
}

/** The code and state Cumulus ID returned to this page, or null when this load is not a return. */
export function returnedCodeAndState(search: string): { code: string; state: string } | null {
  const params = new URLSearchParams(search);
  const code = params.get("code");
  const state = params.get("state");
  return code && state ? { code, state } : null;
}
