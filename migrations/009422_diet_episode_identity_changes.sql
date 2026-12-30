-- Append-only audit for updating a provisional newborn label without changing the admission episode.
CREATE TABLE IF NOT EXISTS siash_diet_episode_identity_changes (
 id UUID PRIMARY KEY,
 episode_id UUID NOT NULL,
 username TEXT NOT NULL REFERENCES siash_users(username),
 bed_number INTEGER NOT NULL CHECK (bed_number BETWEEN 1 AND 10),
 previous_identifier TEXT NOT NULL CHECK (length(btrim(previous_identifier)) BETWEEN 1 AND 120),
 new_identifier TEXT NOT NULL CHECK (length(btrim(new_identifier)) BETWEEN 2 AND 120),
 reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
 state_revision BIGINT NOT NULL CHECK (state_revision > 0),
 bed_before JSONB NOT NULL CHECK (jsonb_typeof(bed_before)='object'),
 bed_after JSONB NOT NULL CHECK (jsonb_typeof(bed_after)='object'),
 changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 CHECK (previous_identifier <> new_identifier)
);
CREATE INDEX IF NOT EXISTS siash_diet_episode_identity_changes_bed_time_idx
 ON siash_diet_episode_identity_changes(bed_number,changed_at DESC);
CREATE OR REPLACE FUNCTION siash_diet_episode_identity_change_no_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog
AS $diet_identity_guard$
BEGIN
 RAISE EXCEPTION 'Diet episode identity change audit is append-only';
END
$diet_identity_guard$;
DROP TRIGGER IF EXISTS siash_diet_episode_identity_change_immutable
 ON siash_diet_episode_identity_changes;
CREATE TRIGGER siash_diet_episode_identity_change_immutable
 BEFORE UPDATE OR DELETE ON siash_diet_episode_identity_changes
 FOR EACH ROW EXECUTE FUNCTION siash_diet_episode_identity_change_no_mutation();
DROP TRIGGER IF EXISTS siash_diet_episode_identity_change_no_truncate
 ON siash_diet_episode_identity_changes;
CREATE TRIGGER siash_diet_episode_identity_change_no_truncate
 BEFORE TRUNCATE ON siash_diet_episode_identity_changes
 FOR EACH STATEMENT EXECUTE FUNCTION siash_diet_episode_identity_change_no_mutation();
ALTER TABLE siash_diet_episode_identity_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON siash_diet_episode_identity_changes FROM PUBLIC;
DO $diet_identity_acl$
DECLARE api_role text;
BEGIN
 FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
  EXECUTE format('REVOKE ALL ON TABLE siash_diet_episode_identity_changes FROM %I',api_role);
 END LOOP;
END
$diet_identity_acl$;
