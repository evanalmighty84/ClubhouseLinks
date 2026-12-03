BEGIN;
ALTER TABLE sales_prospect_drafts ADD COLUMN IF NOT EXISTS attachment_manifest jsonb NOT NULL DEFAULT '[]'::jsonb;
COMMIT;
