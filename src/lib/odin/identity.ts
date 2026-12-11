import { jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Role } from "./types.ts";

/**
 * Who is asking. The role is decided here, on the server, from a verified
 * Cumulus ID token. Nothing the client sends in a body or query string can
 * raise it.
 */
export interface Identity {
  subject: string | null;
  role: Role;
}

export const ANONYMOUS: Identity = { subject: null, role: "observer" };

export interface CumulusConfig {
  issuer: string;
  audience: string;
  commanders: Set<string>;
  analysts: Set<string>;
}

/** The live Cumulus ID realm. Tokens carry this exact string as `iss`. */
export const DEFAULT_CUMULUS_ISSUER = "https://id.cumuluscloud.app/realms/cumulus";
export const DEFAULT_AUDIENCE = "odin-daemon";
const MAX_TOKEN_LENGTH = 4096;
const ALLOWED_ALGORITHMS = ["EdDSA", "ES256", "RS256"];

export function parseSubjectList(value: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of (value ?? "").split(",")) {
    const trimmed = part.trim();
    if (trimmed) out.add(trimmed);
  }
  return out;
}

export function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1];
  return token.length > 0 && token.length <= MAX_TOKEN_LENGTH ? token : null;
}

/** Keycloak-style realm key set for an issuer: `<issuer>/protocol/openid-connect/certs`. */
export function jwksUrlFor(issuer: string): string {
  return `${issuer.replace(/\/+$/, "")}/protocol/openid-connect/certs`;
}

export function roleForSubject(subject: string, config: CumulusConfig): Role {
  if (config.commanders.has(subject)) return "commander";
  if (config.analysts.has(subject)) return "analyst";
  return "observer";
}

/**
 * Verify a Cumulus ID access token and map its subject to a role. Any failure
 * (missing token, bad signature, wrong issuer or audience, expired, no subject)
 * returns the anonymous observer identity. It never throws and never upgrades.
 */
export async function identityFromToken(
  token: string | null,
  config: CumulusConfig,
  keys: JWTVerifyGetKey | CryptoKey | Uint8Array,
): Promise<Identity> {
  if (!token) return ANONYMOUS;
  try {
    const { payload } = await jwtVerify(token, keys as JWTVerifyGetKey, {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ALLOWED_ALGORITHMS,
      requiredClaims: ["exp", "sub"],
    });
    if (typeof payload.sub !== "string" || !payload.sub) return ANONYMOUS;
    return { subject: payload.sub, role: roleForSubject(payload.sub, config) };
  } catch {
    return ANONYMOUS;
  }
}
