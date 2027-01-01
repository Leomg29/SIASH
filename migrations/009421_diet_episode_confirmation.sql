-- Audited, explicit confirmation for legacy occupied admissions without trusted episode identity.
CREATE TABLE IF NOT EXISTS siash_diet_episode_confirmations (
 id UUID PRIMARY KEY,
 episode_id UUID NOT NULL UNIQUE,
 username TEXT NOT NULL REFERENCES siash_users(username),
 bed_number INTEGER NOT NULL CHECK (bed_number BETWEEN 1 AND 10),
 rn_identifier TEXT NOT NULL CHECK (length(btrim(rn_identifier)) BETWEEN 1 AND 120),
 reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
 confirmed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 state_revision BIGINT NOT NULL CHECK (state_revision > 0),
 bed_before JSONB NOT NULL CHECK (jsonb_typeof(bed_before)='object'),
 bed_after JSONB NOT NULL CHECK (jsonb_typeof(bed_after)='object')
);
CREATE INDEX IF NOT EXISTS siash_diet_episode_confirmations_bed_time_idx
 ON siash_diet_episode_confirmations(bed_number,confirmed_at DESC);
CREATE OR REPLACE FUNCTION siash_diet_episode_confirmation_no_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog
AS $diet_episode_guard$
BEGIN
 RAISE EXCEPTION 'Diet episode confirmation audit is append-only';
END
$diet_episode_guard$;
DROP TRIGGER IF EXISTS siash_diet_episode_confirmation_immutable
 ON siash_diet_episode_confirmations;
CREATE TRIGGER siash_diet_episode_confirmation_immutable
 BEFORE UPDATE OR DELETE ON siash_diet_episode_confirmations
 FOR EACH ROW EXECUTE FUNCTION siash_diet_episode_confirmation_no_mutation();
DROP TRIGGER IF EXISTS siash_diet_episode_confirmation_no_truncate
 ON siash_diet_episode_confirmations;
CREATE TRIGGER siash_diet_episode_confirmation_no_truncate
 BEFORE TRUNCATE ON siash_diet_episode_confirmations
 FOR EACH STATEMENT EXECUTE FUNCTION siash_diet_episode_confirmation_no_mutation();
ALTER TABLE siash_diet_episode_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON siash_diet_episode_confirmations FROM PUBLIC;
DO $diet_episode_acl$
DECLARE api_role text;
BEGIN
 FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
  EXECUTE format('REVOKE ALL ON TABLE siash_diet_episode_confirmations FROM %I',api_role);
 END LOOP;
END
$diet_episode_acl$;
