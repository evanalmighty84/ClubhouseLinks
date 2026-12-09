BEGIN;
ALTER TABLE sales_prospect_drafts ADD COLUMN IF NOT EXISTS cc_manifest jsonb NOT NULL DEFAULT '[]'::jsonb;
COMMIT;
