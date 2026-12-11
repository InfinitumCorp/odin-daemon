import assert from "node:assert/strict";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose";
import {
  ANONYMOUS,
  bearerToken,
  identityFromToken,
  parseSubjectList,
  type CumulusConfig,
} from "./identity.ts";

const ISSUER = "https://id.cumuluscloud.app";
const AUDIENCE = "odin-daemon";

const config: CumulusConfig = {
  issuer: ISSUER,
  audience: AUDIENCE,
  commanders: parseSubjectList(" cid_cmd_1 , ,cid_cmd_2 "),
  analysts: parseSubjectList("cid_an_1"),
};

const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: "EdDSA" }] });

async function mint(
  claims: { sub?: string; iss?: string; aud?: string; exp?: number } = {},
  key = pair.privateKey,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  let jwt = new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(claims.iss ?? ISSUER)
    .setAudience(claims.aud ?? AUDIENCE)
    .setIssuedAt(now);
  if (claims.sub !== undefined) jwt = jwt.setSubject(claims.sub);
  jwt = jwt.setExpirationTime(claims.exp ?? now + 600);
  return jwt.sign(key);
}

test("parseSubjectList trims and drops empty entries", () => {
  assert.deepEqual([...parseSubjectList(" a , ,b ,")], ["a", "b"]);
  assert.equal(parseSubjectList(undefined).size, 0);
});

test("bearerToken reads only a well-formed Bearer header", () => {
  assert.equal(bearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(bearerToken("bearer abc"), "abc");
  assert.equal(bearerToken("Basic abc"), null);
  assert.equal(bearerToken("Bearer a b"), null);
  assert.equal(bearerToken(null), null);
  assert.equal(bearerToken(`Bearer ${"x".repeat(5000)}`), null);
});

test("no token is the anonymous observer", async () => {
  assert.deepEqual(await identityFromToken(null, config, keys), ANONYMOUS);
});

test("a valid token from an allowlisted commander is a commander", async () => {
  const token = await mint({ sub: "cid_cmd_1" });
  assert.deepEqual(await identityFromToken(token, config, keys), {
    subject: "cid_cmd_1",
    role: "commander",
  });
});

test("an allowlisted analyst is an analyst, and any other signed-in person is an observer", async () => {
  const analyst = await identityFromToken(await mint({ sub: "cid_an_1" }), config, keys);
  assert.equal(analyst.role, "analyst");
  const stranger = await identityFromToken(await mint({ sub: "cid_nobody" }), config, keys);
  assert.deepEqual(stranger, { subject: "cid_nobody", role: "observer" });
});

test("no allowlist means nobody can command (fail closed)", async () => {
  const open: CumulusConfig = { ...config, commanders: new Set(), analysts: new Set() };
  const identity = await identityFromToken(await mint({ sub: "cid_cmd_1" }), open, keys);
  assert.equal(identity.role, "observer");
});

test("a token signed by another key is refused", async () => {
  const other = await generateKeyPair("EdDSA", { crv: "Ed25519" });
  const forged = await mint({ sub: "cid_cmd_1" }, other.privateKey);
  assert.deepEqual(await identityFromToken(forged, config, keys), ANONYMOUS);
});

test("wrong issuer, wrong audience, expired and subject-less tokens are refused", async () => {
  assert.deepEqual(
    await identityFromToken(await mint({ sub: "cid_cmd_1", iss: "https://evil.example" }), config, keys),
    ANONYMOUS,
  );
  assert.deepEqual(
    await identityFromToken(await mint({ sub: "cid_cmd_1", aud: "other-app" }), config, keys),
    ANONYMOUS,
  );
  assert.deepEqual(
    await identityFromToken(await mint({ sub: "cid_cmd_1", exp: Math.floor(Date.now() / 1000) - 60 }), config, keys),
    ANONYMOUS,
  );
  assert.deepEqual(await identityFromToken(await mint({}), config, keys), ANONYMOUS);
});

test("an unsigned token and a garbage string are refused", async () => {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
  const body = Buffer.from(
    JSON.stringify({ sub: "cid_cmd_1", iss: ISSUER, aud: AUDIENCE, exp: 4102444800 }),
  ).toString("base64url");
  assert.deepEqual(await identityFromToken(`${header}.${body}.`, config, keys), ANONYMOUS);
  assert.deepEqual(await identityFromToken("not-a-jwt", config, keys), ANONYMOUS);
});

test("the default issuer is the live realm, and its key set is the realm's certs endpoint", async () => {
  const { DEFAULT_CUMULUS_ISSUER, jwksUrlFor } = await import("./identity.ts");
  assert.equal(DEFAULT_CUMULUS_ISSUER, "https://id.cumuluscloud.app/realms/cumulus");
  assert.equal(
    jwksUrlFor(DEFAULT_CUMULUS_ISSUER),
    "https://id.cumuluscloud.app/realms/cumulus/protocol/openid-connect/certs",
  );
  assert.equal(
    jwksUrlFor("https://id.cumuluscloud.app/realms/cumulus/"),
    "https://id.cumuluscloud.app/realms/cumulus/protocol/openid-connect/certs",
  );
});
