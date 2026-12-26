-- Additive. Roll back by reverting the application, retaining the audit tables.
CREATE TABLE IF NOT EXISTS siash_shift_revocations (
 session_id uuid PRIMARY KEY,
 expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS siash_shift_requests (
 protocol uuid PRIMARY KEY,
 record_id uuid NOT NULL UNIQUE,
 shift_id uuid NOT NULL,
 closure_id uuid NOT NULL,
 requester text NOT NULL REFERENCES siash_users(username),
 original jsonb NOT NULL CHECK(jsonb_typeof(original)='object'),
 digest text NOT NULL UNIQUE CHECK(length(digest)=64),
 evidence jsonb NOT NULL,
 occurred_at timestamptz NOT NULL,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 justification text NOT NULL CHECK(length(btrim(justification)) BETWEEN 10 AND 1500),
 UNIQUE(protocol,requester),
 CHECK(original->>'author'=requester AND (original->>'shiftId')::uuid=shift_id
       AND (original->>'recordId')::uuid=record_id)
);
CREATE INDEX IF NOT EXISTS siash_shift_requests_user ON siash_shift_requests(requester,received_at);
-- One immutable outcome. An approved outcome IS the complementary record.
CREATE TABLE IF NOT EXISTS siash_shift_decisions (
 protocol uuid PRIMARY KEY,
 requester text NOT NULL,
 reviewer text NOT NULL REFERENCES siash_users(username) CHECK(reviewer<>requester),
 reviewer_role text NOT NULL CHECK(reviewer_role IN ('owner','clinical_supervisor')),
 status text NOT NULL CHECK(status IN ('approved','rejected')),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1500),
 decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 supplement_id uuid UNIQUE,
 CHECK((status='approved')=(supplement_id IS NOT NULL)),
 FOREIGN KEY(protocol,requester) REFERENCES siash_shift_requests(protocol,requester)
);
CREATE OR REPLACE FUNCTION siash_shift_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $shift_guard$
BEGIN RAISE EXCEPTION 'Immutable shift recovery audit'; END $shift_guard$;
DO $$ DECLARE t text; api_role text; BEGIN
 FOREACH t IN ARRAY ARRAY['siash_shift_requests','siash_shift_decisions','siash_shift_revocations'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=t::regclass AND tgname='shift_no_change') THEN
   EXECUTE format('CREATE TRIGGER shift_no_change BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION siash_shift_immutable()',t);
  END IF;
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON %I FROM PUBLIC',t);
  -- Hosted databases can grant privileges directly to API roles by default.
  FOR api_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
   EXECUTE format('REVOKE ALL ON TABLE %I FROM %I',t,api_role);
  END LOOP;
 END LOOP;
END $$;
