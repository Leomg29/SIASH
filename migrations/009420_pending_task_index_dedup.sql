-- Preserve uniqueness while removing the redundant constraint-owned index.
-- The explicit index is created first so the migration never opens a uniqueness gap.
CREATE UNIQUE INDEX IF NOT EXISTS siash_pending_legacy_key_unique
  ON public.siash_pending_tasks(legacy_key);

ALTER TABLE public.siash_pending_tasks
  DROP CONSTRAINT IF EXISTS siash_pending_tasks_legacy_key_key;
