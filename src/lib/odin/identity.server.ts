import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose";
import { env } from "../env.server.ts";
import {
  ANONYMOUS,
  bearerToken,
  DEFAULT_AUDIENCE,
  DEFAULT_CUMULUS_ISSUER,
  type CumulusConfig,
  type Identity,
  identityFromToken,
  parseSubjectList,
} from "./identity.ts";

/**
 * Cumulus ID settings, read from the environment. Commander and analyst
 * subjects are allowlists; with none set, nobody can command (fail closed).
 * No secret is needed: tokens are checked against the issuer's public keys.
 */
export function cumulusConfig(): CumulusConfig {
  return {
    issuer: env("CUMULUS_ID_ISSUER") ?? DEFAULT_CUMULUS_ISSUER,
    audience: env("ODIN_AUDIENCE") ?? DEFAULT_AUDIENCE,
    commanders: parseSubjectList(env("ODIN_COMMANDER_SUBJECTS")),
    analysts: parseSubjectList(env("ODIN_ANALYST_SUBJECTS")),
  };
}

export interface AuthOptions {
  config?: CumulusConfig;
  /** Test seam: replaces the remote JWKS lookup. */
  keys?: JWTVerifyGetKey;
}

const jwksCache = new Map<string, JWTVerifyGetKey>();

function remoteKeys(url: string): JWTVerifyGetKey {
  let keys = jwksCache.get(url);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(url));
    jwksCache.set(url, keys);
  }
  return keys;
}

/** Resolve the caller's identity from `Authorization: Bearer <Cumulus ID token>`. */
export async function identityFromRequest(
  request: Request,
  options: AuthOptions = {},
): Promise<Identity> {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return ANONYMOUS;
  const config = options.config ?? cumulusConfig();
  const jwks = env("CUMULUS_ID_JWKS_URL") ?? `${config.issuer}/.well-known/jwks.json`;
  const keys = options.keys ?? remoteKeys(jwks);
  try {
    return await identityFromToken(token, config, keys);
  } catch {
    return ANONYMOUS;
  }
}
