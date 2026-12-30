'use strict';

// SIASH authenticates and authorizes its own API in Express; its PostgreSQL
// tables are not an alternative API for Supabase browser roles. Keep the
// allowlist explicit so unrelated schemas and tables are never changed.
module.exports = `
DO $siash_api_access$
DECLARE
  target_schema name := pg_catalog.current_schema();
  target text;
  target_oid regclass;
  grantee text;
  grantee_sql text;
  col record;
  seq record;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'siash_users','siash_state','siash_documents','siash_doc_access',
    'siash_doc_artifacts','siash_doc_publication_audit','siash_state_history',
    'siash_pending_tasks','siash_pending_history','siash_pipa_cancellation_audit',
    'siash_pipa_rectification_audit','siash_daily_admission_records',
    'siash_census_auto_closures','siash_census_late_requests',
    'siash_census_late_events','siash_cloud_audit',
    'siash_diet_episode_confirmations','siash_diet_episode_identity_changes'
  ] LOOP
    target_oid := pg_catalog.to_regclass(pg_catalog.format('%I.%I', target_schema, target));
    IF target_oid IS NULL THEN
      RAISE EXCEPTION 'Expected SIASH table %.% not found', target_schema, target;
    END IF;
    EXECUTE pg_catalog.format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', target_schema, target);
    -- Do not force RLS: the existing trusted database owner continues to work
    -- through Express. No policies or grants for application users are added.
    FOR grantee IN
      SELECT 'PUBLIC'::text
      UNION ALL
      SELECT rolname::text FROM pg_catalog.pg_roles
      WHERE rolname IN ('anon','authenticated')
    LOOP
      grantee_sql := CASE WHEN grantee = 'PUBLIC' THEN 'PUBLIC'
                           ELSE pg_catalog.format('%I', grantee) END;
      EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %s', target_schema, target, grantee_sql);
      -- A table REVOKE does not remove separately granted column privileges.
      FOR col IN SELECT attname FROM pg_catalog.pg_attribute
        WHERE attrelid = target_oid AND attnum > 0 AND NOT attisdropped AND attacl IS NOT NULL
      LOOP
        EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES (%I) ON TABLE %I.%I FROM %s',
                                  col.attname, target_schema, target, grantee_sql);
      END LOOP;
      -- Restrict only sequences owned by an allowlisted SIASH table.
      FOR seq IN SELECT n.nspname, s.relname
        FROM pg_catalog.pg_class s
        JOIN pg_catalog.pg_namespace n ON n.oid = s.relnamespace
        JOIN pg_catalog.pg_depend d ON d.objid = s.oid AND d.classid = 'pg_catalog.pg_class'::regclass
          AND d.refclassid = 'pg_catalog.pg_class'::regclass AND d.refobjid = target_oid
          AND d.deptype IN ('a','i')
        WHERE s.relkind = 'S'
      LOOP
        EXECUTE pg_catalog.format('REVOKE ALL PRIVILEGES ON SEQUENCE %I.%I FROM %s',
                                  seq.nspname, seq.relname, grantee_sql);
      END LOOP;
    END LOOP;
  END LOOP;
END
$siash_api_access$;
`;
