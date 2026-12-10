BEGIN;
ALTER TABLE hoa_residents ADD COLUMN IF NOT EXISTS email text;
CREATE TABLE IF NOT EXISTS hoa_resident_communications (
 id bigserial PRIMARY KEY,
 neighborhood_id bigint NOT NULL REFERENCES hoa_neighborhoods(id),
 campaign_id uuid NOT NULL,
 resident_id bigint REFERENCES hoa_residents(id) ON DELETE SET NULL,
 board_resident_id bigint NOT NULL,
 channel text NOT NULL CHECK(channel IN ('email','sms')),
 recipient text NOT NULL,
 subject text NOT NULL,
 is_test boolean NOT NULL DEFAULT false,
 status text NOT NULL DEFAULT 'prepared' CHECK(status IN ('prepared','sent_manual')),
 prepared_at timestamptz NOT NULL DEFAULT now(),
 confirmed_at timestamptz,
 confirmed_by bigint,
 UNIQUE(neighborhood_id,campaign_id,recipient)
);
CREATE INDEX IF NOT EXISTS hoa_resident_communications_community_time
 ON hoa_resident_communications(neighborhood_id,prepared_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS hoa_resident_communications_resident
 ON hoa_resident_communications(neighborhood_id,resident_id,prepared_at DESC);
COMMIT;
