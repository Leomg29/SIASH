-- Harden existing append-only trigger functions and the public RLS event-trigger helper.
-- Trigger execution does not require callers to hold EXECUTE on the trigger function.
-- The event trigger remains installed and runs as its owner; direct API execution is revoked.
ALTER FUNCTION public.rls_auto_enable() SET search_path = pg_catalog;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

ALTER FUNCTION public.siash_census_late_no_mutation() SET search_path = pg_catalog;
ALTER FUNCTION public.siash_docs_audit_no_mutation() SET search_path = pg_catalog;
ALTER FUNCTION public.siash_pipa_rectification_no_mutation() SET search_path = pg_catalog;
ALTER FUNCTION public.siash_shift_immutable() SET search_path = pg_catalog;
