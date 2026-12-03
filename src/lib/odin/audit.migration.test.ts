import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

// The audit table is append-only in the database, not just by its hash chain.
// This applies the real migration files to an embedded Postgres and checks
// that no code path with the Worker's role can rewrite a recorded row.

const MIGRATIONS = [
  "supabase/migrations/20261107202525_odin_daemon.sql",
  "supabase/migrations/20261203000000_odin_audit.sql",
];

async function migrated(): Promise<PGlite> {
  const pg = new PGlite();
  for (const path of MIGRATIONS) {
    await pg.exec(await readFile(path, "utf8"));
  }
  await pg.query(
    `insert into odin_daemon.odin_audit
       (exercise, seq, at, subject, role, action, outcome, tick, detail, prev, hash)
     values ('hearth', 1, '2026-12-03T00:00:00.000Z', 'cid_cmd', 'commander',
             'approve', 'accepted', 3, '', 'genesis', 'h1')`,
  );
  return pg;
}

async function refused(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

test("the migration can run twice and the audit row is still there", async () => {
  const pg = await migrated();
  for (const path of MIGRATIONS) await pg.exec(await readFile(path, "utf8"));
  const rows = await pg.query<{ n: number }>("select count(*)::int as n from odin_daemon.odin_audit");
  assert.equal(rows.rows[0].n, 1);
});

test("an audit row cannot be updated", async () => {
  const pg = await migrated();
  const message = await refused(() =>
    pg.query("update odin_daemon.odin_audit set outcome = 'denied' where seq = 1"),
  );
  assert.match(message, /append-only/);
  const rows = await pg.query<{ outcome: string }>("select outcome from odin_daemon.odin_audit");
  assert.equal(rows.rows[0].outcome, "accepted");
});

test("an audit row cannot be deleted", async () => {
  const pg = await migrated();
  const message = await refused(() => pg.query("delete from odin_daemon.odin_audit where seq = 1"));
  assert.match(message, /append-only/);
  const rows = await pg.query<{ n: number }>("select count(*)::int as n from odin_daemon.odin_audit");
  assert.equal(rows.rows[0].n, 1);
});

test("the audit table cannot be truncated", async () => {
  const pg = await migrated();
  const message = await refused(() => pg.exec("truncate odin_daemon.odin_audit"));
  assert.match(message, /append-only/);
});

test("new audit rows can still be appended", async () => {
  const pg = await migrated();
  await pg.query(
    `insert into odin_daemon.odin_audit
       (exercise, seq, at, subject, role, action, outcome, tick, detail, prev, hash)
     values ('hearth', 2, '2026-12-03T00:00:01.000Z', 'cid_cmd', 'commander',
             'deny', 'denied', 3, 'ignored', 'h1', 'h2')`,
  );
  const rows = await pg.query<{ n: number }>("select count(*)::int as n from odin_daemon.odin_audit");
  assert.equal(rows.rows[0].n, 2);
});
