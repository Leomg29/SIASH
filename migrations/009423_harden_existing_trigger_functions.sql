-- Harden existing append-only trigger functions and the public RLS event-trigger helper.
-- Keep the migration portable to isolated PostgreSQL test databases where Supabase's
-- rls_auto_enable event trigger and API roles are intentionally absent.
DO $siash_function_hardening$
DECLARE
  function_signature text;
  target_function regprocedure;
  api_role text;
BEGIN
  FOREACH function_signature IN ARRAY ARRAY[
    'public.rls_auto_enable()',
    'public.siash_census_late_no_mutation()',
    'public.siash_docs_audit_no_mutation()',
    'public.siash_pipa_rectification_no_mutation()',
    'public.siash_shift_immutable()'
  ] LOOP
    target_function := pg_catalog.to_regprocedure(function_signature);
    IF target_function IS NOT NULL THEN
      EXECUTE pg_catalog.format(
        'ALTER FUNCTION %s SET search_path = pg_catalog',
        target_function
      );
      EXECUTE pg_catalog.format(
        'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC',
        target_function
      );
      FOR api_role IN
        SELECT rolname FROM pg_catalog.pg_roles
        WHERE rolname IN ('anon', 'authenticated')
      LOOP
        EXECUTE pg_catalog.format(
          'REVOKE EXECUTE ON FUNCTION %s FROM %I',
          target_function,
          api_role
        );
      END LOOP;
    END IF;
  END LOOP;
END
$siash_function_hardening$;
