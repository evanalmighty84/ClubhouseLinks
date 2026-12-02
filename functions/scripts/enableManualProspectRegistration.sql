\set ON_ERROR_STOP on
BEGIN;
LOCK TABLE sales_prospect_verified_recipients IN ACCESS EXCLUSIVE MODE;
DO $migration$
DECLARE
  old_expr text;
  constraint_name constant text := 'sales_prospect_verified_recipients_verified_source_check';
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO old_expr
  FROM pg_constraint
  WHERE conrelid='sales_prospect_verified_recipients'::regclass
    AND conname=constraint_name AND contype='c';
  IF old_expr IS NULL THEN
    RAISE EXCEPTION 'Expected verification source check constraint not found';
  END IF;
  IF position(quote_literal('manual_prospect') IN old_expr)>0 THEN
    RAISE NOTICE 'manual_prospect already allowed';
  ELSE
    EXECUTE format('ALTER TABLE sales_prospect_verified_recipients DROP CONSTRAINT %I',constraint_name);
    EXECUTE format('ALTER TABLE sales_prospect_verified_recipients ADD CONSTRAINT %I CHECK ((%s) OR verified_source = %L)',constraint_name,old_expr,'manual_prospect');
  END IF;
END;
$migration$;
COMMIT;
SELECT pg_get_constraintdef(oid) AS verification_source_constraint
FROM pg_constraint
WHERE conrelid='sales_prospect_verified_recipients'::regclass
AND conname='sales_prospect_verified_recipients_verified_source_check';
