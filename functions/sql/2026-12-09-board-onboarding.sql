BEGIN;
ALTER TABLE hoa_neighborhoods ADD COLUMN IF NOT EXISTS onboarding_complete boolean NOT NULL DEFAULT false;
ALTER TABLE hoa_neighborhoods ADD COLUMN IF NOT EXISTS onboarding_completed_at timestamptz;
ALTER TABLE hoa_neighborhoods ADD COLUMN IF NOT EXISTS onboarding_completed_by bigint;
COMMIT;
