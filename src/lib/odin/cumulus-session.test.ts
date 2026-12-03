import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeUrl,
  challengeFor,
  clearToken,
  CUMULUS_TOKEN_KEY,
  currentToken,
  expiryOf,
  type KeyValueStore,
  randomVerifier,
  readPkce,
  returnedCodeAndState,
  storeToken,
  tokenExchangeBody,
} from "./cumulus-session.ts";

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

function jwtWithExp(exp: number): string {
  const b64 = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${b64({ alg: "ES256" })}.${b64({ sub: "cid_1", exp })}.sig`;
}

test("the S256 challenge matches the RFC 7636 appendix B vector", async () => {
  assert.equal(
    await challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
});

test("a generated verifier is 64 unreserved characters and differs each time", () => {
  const a = randomVerifier();
  const b = randomVerifier();
  assert.equal(a.length, 64);
  assert.match(a, /^[A-Za-z0-9\-._~]+$/);
  assert.notEqual(a, b);
});

test("the authorize URL carries the client, PKCE and state, and nothing else", () => {
  const url = new URL(
    authorizeUrl({
      issuer: "https://id.cumuluscloud.app/realms/cumulus",
      clientId: "odin-web",
      redirectUri: "https://odin.example/",
      pkce: { verifier: "v", challenge: "c", state: "s" },
    }),
  );
  assert.equal(url.pathname, "/realms/cumulus/protocol/openid-connect/auth");
  assert.equal(url.searchParams.get("client_id"), "odin-web");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), "c");
  assert.equal(url.searchParams.get("state"), "s");
  assert.equal(url.searchParams.has("client_secret"), false);
});

test("the create-a-Cumulus-ID link goes to the registration endpoint", () => {
  const url = new URL(
    authorizeUrl({
      issuer: "https://id.cumuluscloud.app/realms/cumulus",
      clientId: "odin-web",
      redirectUri: "https://odin.example/",
      pkce: { verifier: "v", challenge: "c", state: "s" },
      register: true,
    }),
  );
  assert.equal(url.pathname, "/realms/cumulus/protocol/openid-connect/registrations");
});

test("the token exchange sends the verifier and no secret", () => {
  const body = tokenExchangeBody({
    clientId: "odin-web",
    redirectUri: "https://odin.example/",
    code: "abc",
    verifier: "v",
  });
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("code_verifier"), "v");
  assert.equal(body.has("client_secret"), false);
});

test("expiry is read from the exp claim and a malformed token has none", () => {
  assert.equal(expiryOf(jwtWithExp(2_000_000_000)), 2_000_000_000);
  assert.equal(expiryOf("not-a-jwt"), null);
  assert.equal(expiryOf("a.b.c"), null);
});

test("a token with a future expiry is stored and read back until it expires", () => {
  const store = memoryStore();
  const token = jwtWithExp(1000);
  assert.ok(storeToken(store, token, 500));
  assert.equal(currentToken(store, 999), token);
  assert.equal(currentToken(store, 1000), null);
  assert.equal(store.data.has(CUMULUS_TOKEN_KEY), false, "an expired token is dropped");
});

test("an expired or unreadable token is never stored", () => {
  const store = memoryStore();
  assert.equal(storeToken(store, jwtWithExp(100), 500), null);
  assert.equal(storeToken(store, "garbage", 500), null);
  assert.equal(store.data.size, 0);
});

test("a corrupt stored value reads as signed out and is cleared", () => {
  const store = memoryStore();
  store.setItem(CUMULUS_TOKEN_KEY, "{not json");
  assert.equal(currentToken(store, 0), null);
  assert.equal(store.data.has(CUMULUS_TOKEN_KEY), false);
});

test("clearing the token signs the tab out", () => {
  const store = memoryStore();
  storeToken(store, jwtWithExp(1000), 0);
  clearToken(store);
  assert.equal(currentToken(store, 0), null);
});

test("the saved PKCE pair is read back only when all three fields are present", () => {
  const pair = { verifier: "v", challenge: "c", state: "s" };
  assert.deepEqual(readPkce(JSON.stringify(pair)), pair);
  assert.equal(readPkce(null), null);
  assert.equal(readPkce("{not json"), null);
  assert.equal(readPkce(JSON.stringify({ verifier: "v", state: "s" })), null);
  assert.equal(readPkce(JSON.stringify({ verifier: 1, challenge: "c", state: "s" })), null);
});

test("a page load is a return from Cumulus ID only when it carries a code and a state", () => {
  assert.deepEqual(returnedCodeAndState("?code=abc&state=xyz"), { code: "abc", state: "xyz" });
  assert.equal(returnedCodeAndState(""), null);
  assert.equal(returnedCodeAndState("?code=abc"), null);
  assert.equal(returnedCodeAndState("?error=access_denied&state=xyz"), null);
});
