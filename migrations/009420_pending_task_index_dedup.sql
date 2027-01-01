-- Preserve uniqueness while removing the redundant constraint-owned index.
-- The explicit index is created first so the migration never opens a uniqueness gap.
CREATE UNIQUE INDEX IF NOT EXISTS siash_pending_legacy_key_unique
  ON siash_pending_tasks(legacy_key);

-- IF NOT EXISTS checks only the name. Refuse to remove the constraint unless
-- that name resolves to a valid, ready, single-column UNIQUE index on legacy_key.
DO $validate_pending_unique$
DECLARE
 target_table regclass := pg_catalog.to_regclass('siash_pending_tasks');
 target_index regclass := pg_catalog.to_regclass('siash_pending_legacy_key_unique');
 target_column smallint;
BEGIN
 IF target_table IS NULL THEN
  RAISE EXCEPTION 'SIASH pending-task table is missing';
 END IF;
 SELECT attnum INTO target_column FROM pg_catalog.pg_attribute
  WHERE attrelid=target_table AND attname='legacy_key' AND attnum>0 AND NOT attisdropped;
 IF target_column IS NULL OR target_index IS NULL OR NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_index i
  WHERE i.indexrelid=target_index AND i.indrelid=target_table
   AND i.indisunique AND i.indisvalid AND i.indisready
   AND i.indpred IS NULL AND i.indexprs IS NULL
   AND i.indnkeyatts=1 AND i.indnatts=1 AND i.indkey[0]=target_column
 ) THEN
  RAISE EXCEPTION 'Expected valid UNIQUE index on siash_pending_tasks(legacy_key); constraint retained';
 END IF;
END
$validate_pending_unique$;

ALTER TABLE siash_pending_tasks
  DROP CONSTRAINT IF EXISTS siash_pending_tasks_legacy_key_key;
