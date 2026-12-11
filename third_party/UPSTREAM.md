# Vendored: inf512-v1 reference library

- Upstream repo: `InfinitumCorp/infinitum-crypto`, branch `feat/inf512-v1`
- Upstream commit: `6d7b7751354059ee594cf3635e9cdf07780da371`
  ("Add README and SECURITY-ENCRYPTION.md")
- Vendored: `src/format.ts`, `src/node.ts`, `src/web.ts`, `src/index.ts`,
  `vectors/inf512-v1.json`
- Local copy: `third_party/inf512-v1/`

## Deviations

The only change from upstream is mechanical: relative import specifiers use the
`.ts` extension (`./format.ts`) instead of upstream's `.js` (`./format.js`).
This checkout runs TypeScript directly under `node --experimental-strip-types`
(see the `test` script in `package.json`), which requires resolvable
specifiers; upstream compiles with `tsc` first, so `.js` works there.

Everything else — including `format.ts`'s frozen envelope bytes,
`vectors/inf512-v1.json`, and all crypto logic — is byte-identical to upstream.
The vectors are the contract; do not edit them here. Regenerate or change the
envelope only in the upstream repo and re-vendor.

Upstream docs (`README.md`, `SECURITY-ENCRYPTION.md`) were not copied into this
directory because this repo carries its own integration-scoped
`SECURITY-ENCRYPTION.md` at the root; read them in the upstream repo for the
library-level picture (Argon2id defaults, Kotlin/Swift status, GCM nonce
budget).
