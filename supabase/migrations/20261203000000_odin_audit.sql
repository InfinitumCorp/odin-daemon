-- ODIN° DAEMON — append-only audit trail for gated commands.
--
-- One hash chain per exercise: each row stores the SHA-256 of its own content
-- and the hash of the previous row, and (exercise, seq) is unique, so two
-- writers cannot both claim the same position. Same access rules as the
-- exercise table: RLS on, no policies, Data API roles get nothing.
--
-- Safe to run more than once. Rows are never updated or deleted, and a
-- trigger refuses it, so the chain only grows.

create schema if not exists odin_daemon;

create table if not exists odin_daemon.odin_audit (
  id bigserial primary key,
  exercise text not null,
  seq integer not null check (seq > 0),
  at text not null,
  subject text,
  role text not null check (role in ('observer', 'analyst', 'commander')),
  action text not null,
  outcome text not null check (outcome in ('accepted', 'denied')),
  tick integer not null,
  detail text not null default '',
  prev text not null,
  hash text not null,
  constraint odin_audit_chain_unique unique (exercise, seq)
);

create index if not exists odin_audit_exercise_seq_idx
  on odin_daemon.odin_audit (exercise, seq desc);

alter table odin_daemon.odin_audit enable row level security;

-- Append-only, enforced by the database and not only by the hash chain. The
-- chain would reveal an edit, but a row that can be changed or deleted at all
-- is a row the Worker's own role could rewrite. These triggers refuse every
-- UPDATE, DELETE and TRUNCATE, including from the table owner.
create or replace function odin_daemon.odin_audit_refuse_change()
returns trigger
language plpgsql
as $$
begin
  raise exception 'odin_audit is append-only: % is refused', tg_op
    using errcode = 'insufficient_privilege';
end
$$;

drop trigger if exists odin_audit_no_update_delete on odin_daemon.odin_audit;
create trigger odin_audit_no_update_delete
  before update or delete on odin_daemon.odin_audit
  for each row execute function odin_daemon.odin_audit_refuse_change();

drop trigger if exists odin_audit_no_truncate on odin_daemon.odin_audit;
create trigger odin_audit_no_truncate
  before truncate on odin_daemon.odin_audit
  for each statement execute function odin_daemon.odin_audit_refuse_change();

-- Supabase roles only exist on Supabase, not in the PGLite preview.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on schema odin_daemon from anon, authenticated;
    revoke all on all tables in schema odin_daemon from anon, authenticated;
  end if;
end
$$;
