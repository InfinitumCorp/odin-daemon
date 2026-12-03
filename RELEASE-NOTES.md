# Release notes: ODIN° DAEMON MIL backend

Branch `feat/odin-daemon-mil-backend-12h`. Tabletop simulation only. A person approves every engagement, ROE HOLD blocks resolution, CONJURE stays advisory, and no language model is in the decision path. No analytics, no ads, no commercial store work.

## Unreleased (3 Dec 2026)

### Security and privacy
- Role comes from a verified Cumulus ID token, never from the request body or query. Allowlists are server-side.
- Request bodies are capped at 16 KiB, including chunked bodies (413).
- Per-caller rate limits: reads 300/min, audit reads 60/min, writes 180/min. Over the limit: 429 with `Retry-After`. Counters are per isolate; a global Cloudflare rate-limiting rule is still to be set.
- Every response is `Cache-Control: no-store`, `Vary: Authorization`, `nosniff`.
- Internal error detail is never returned (500 is generic).
- Sign-in is off unless `VITE_AUTH_ENABLED` is exactly `"true"`. An unset variable used to turn on the Grok/Better Auth path, which on a clean checkout fell back to a preview client. ODIN itself signs people in with Cumulus ID only.
- The audit trail is hash-chained and append-only at the database level (migration `20261203000000_odin_audit.sql`, not yet applied to a live project).
- `npm audit --omit=dev` reports 0 vulnerabilities (`ws` pinned to 8.23.1 via override).

### Correctness
- Unknown exercises and scenarios are refused (400) rather than falling back to `hearth`.
- A failed database read returns 503 and no longer resets the exercise.
- A refused save or audit write fails closed (503), with a denied trail entry.
- Commands the engine ignores are recorded as `denied`, not `accepted`.
- Airframe sensing is clamped to [0, 1].
- Cold-start race no longer drops an applied step.
- Batches over 8 commands are refused whole (400).
- A step `steps` or reset `seed` sent as text (or any non-number) is refused with 400 and changes nothing. It used to be silently replaced (1 step, or seed 1107).
- A console bootstrap that may reset the exercise counts against the write limit.

### API
- `GET /api/odin/audit` takes `before` and `limit`, returns `nextBefore`, `truncated`, `chainVerified`.
- `POST /api/odin/step` and `POST /api/odin/reset` as documented in README.md.

### Known limits (see docs/PROGRESS.md, "Open, needs a person")
- No Cumulus ID sign-in UI yet; commanders cannot act from the browser.
- Anonymous observers can advance the clock.
- The Grok App Builder injector is still on every HTML response.
- Better Auth code is still in `src/lib/auth/`, off by default.
