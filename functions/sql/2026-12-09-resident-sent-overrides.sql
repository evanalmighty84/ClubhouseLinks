BEGIN;
CREATE TABLE IF NOT EXISTS hoa_resident_sent_overrides (
 id bigserial PRIMARY KEY,
 neighborhood_id bigint NOT NULL REFERENCES hoa_neighborhoods(id),
 resident_id bigint NOT NULL REFERENCES hoa_residents(id) ON DELETE CASCADE,
 channel text NOT NULL CHECK(channel IN ('email','sms')),
 recipient text NOT NULL,
 sent boolean NOT NULL,
 changed_by bigint NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS hoa_resident_sent_overrides_lookup ON hoa_resident_sent_overrides(neighborhood_id,resident_id,channel,recipient,changed_at DESC,id DESC);
COMMIT;
