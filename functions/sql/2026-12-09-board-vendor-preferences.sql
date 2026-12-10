BEGIN;
CREATE TABLE IF NOT EXISTS hoa_board_vendor_preferences (
 neighborhood_id bigint NOT NULL REFERENCES hoa_neighborhoods(id),
 vendor_id bigint NOT NULL REFERENCES hoa_vendors(id),
 details jsonb NOT NULL DEFAULT '{}'::jsonb,
 removed boolean NOT NULL DEFAULT false,
 updated_by bigint NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(neighborhood_id,vendor_id)
);
COMMIT;
