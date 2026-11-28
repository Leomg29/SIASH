\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '8s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '15s';

-- Run against a verified SIASH database with a temporary read-only account.
-- Return only structural totals. Identifiers used for grouping are never returned.
WITH state AS (
 SELECT revision, payload->'state' AS data FROM public.siash_state WHERE id=1
), modules(name) AS (
 VALUES ('beds'), ('bedMoves'), ('movements'), ('daily'), ('picc'), ('piccEvents'),
        ('pipa'), ('docs'), ('care'), ('careHistory'), ('shiftHistory'), ('shiftEvents')
), arrays AS (
 SELECT modules.name, jsonb_typeof(state.data->modules.name) AS kind,
        CASE WHEN jsonb_typeof(state.data->modules.name)='array' THEN state.data->modules.name ELSE '[]'::jsonb END AS entries
 FROM modules CROSS JOIN state
), items AS (
 SELECT name, item FROM arrays CROSS JOIN LATERAL jsonb_array_elements(entries) AS rows(item)
), keys AS (
 SELECT name, CASE name WHEN 'daily' THEN item->>'date' WHEN 'beds' THEN item->>'n'
                        WHEN 'docs' THEN coalesce(item->>'id',item->>'code') ELSE item->>'id' END AS identity
 FROM items
), repeated AS (
 SELECT name,count(*) AS groups FROM (
  SELECT name,identity FROM keys WHERE identity IS NOT NULL AND identity<>'' GROUP BY name,identity HAVING count(*)>1
 ) duplicates GROUP BY name
)
SELECT jsonb_build_object(
 'central_rows', (SELECT count(*) FROM state),
 'central_revision', (SELECT revision FROM state),
 'revision_valid', (SELECT revision>=1 FROM state),
 'state_is_object', (SELECT jsonb_typeof(data)='object' FROM state),
 'modules', (SELECT jsonb_object_agg(name,jsonb_build_object('type',kind,'array_rows',jsonb_array_length(entries))) FROM arrays),
 'duplicate_key_groups', coalesce((SELECT jsonb_object_agg(name,groups) FROM repeated),'{}'::jsonb),
 'legacy_missing_ids', (SELECT count(*) FROM keys WHERE name IN ('picc','pipa','bedMoves','movements') AND (identity IS NULL OR identity='')),
 'beds_invalid_number', (SELECT count(*) FROM items WHERE name='beds' AND coalesce(item->>'n','') !~ '^(1[0]|[1-9])$'),
 'beds_isolation_mismatch', (SELECT count(*) FROM items WHERE name='beds' AND
  (CASE WHEN item->>'n' IN ('9','10') THEN item->>'isolation' IS DISTINCT FROM 'true'
        ELSE item->>'isolation' IS DISTINCT FROM 'false' END)),
 'daily_invalid_count', (SELECT count(*) FROM items WHERE name='daily' AND coalesce(item->>'internados','') !~ '^(0|[1-9]|10)$'),
 'daily_missing_count', (SELECT count(*) FROM items WHERE name='daily' AND item->>'internados' IS NULL),
 'daily_invalid_date_shape', (SELECT count(*) FROM items WHERE name='daily' AND coalesce(item->>'date','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'),
 'census_mismatch', (SELECT count(*) FROM items WHERE name='daily' AND jsonb_typeof(item->'censusConference')='object' AND
  (item->'censusConference'->>'count' IS DISTINCT FROM item->>'internados' OR
   item->'censusConference'->>'referenceDate' IS DISTINCT FROM item->>'date')),
 'vm_invalid_or_missing', (SELECT count(*) FROM items WHERE name='daily' AND coalesce(item->>'vm','') !~ '^(0|[1-9]|10)$'),
 'history_rows', (SELECT count(*) FROM public.siash_state_history),
 'last_history_at', (SELECT max(saved_at) FROM public.siash_state_history),
 'assisted_recovery_rows', (SELECT count(*) FROM public.siash_state_history WHERE reason LIKE '%"legacy-daily-recovery"%'),
 'cloud_audit_rows', (SELECT count(*) FROM public.siash_cloud_audit),
 'census_audit_rows', (SELECT count(*) FROM public.siash_census_late_events),
 'pipa_cancellation_rows', (SELECT count(*) FROM public.siash_pipa_cancellation_audit),
 'pipa_rectification_rows', (SELECT count(*) FROM public.siash_pipa_rectification_audit),
 'docs_publication_rows', (SELECT count(*) FROM public.siash_doc_publication_audit),
 'pending_audit_rows', (SELECT count(*) FROM public.siash_pending_history),
 'document_artifact_rows', (SELECT count(*) FROM public.siash_doc_artifacts),
 'orphan_document_artifacts', (SELECT count(*) FROM public.siash_doc_artifacts a
  WHERE NOT EXISTS(SELECT 1 FROM public.siash_documents d WHERE d.doc_key=a.doc_key)),
 'orphan_doc_permissions', (SELECT count(*) FROM public.siash_doc_access a
  WHERE NOT EXISTS(SELECT 1 FROM public.siash_users u WHERE u.username=a.username)),
 'user_roles', (SELECT jsonb_build_object(
  'owner', count(*) FILTER (WHERE role='owner'),
  'clinical_supervisor', count(*) FILTER (WHERE role='clinical_supervisor'),
  'operational', count(*) FILTER (WHERE role='operational'),
  'other', count(*) FILTER (WHERE role NOT IN ('owner','clinical_supervisor','operational'))
 ) FROM public.siash_users)
) AS siash_aggregate;
COMMIT;
