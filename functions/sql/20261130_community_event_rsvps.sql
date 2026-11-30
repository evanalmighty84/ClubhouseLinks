\set ON_ERROR_STOP on
BEGIN;

ALTER TABLE hoa_events
    ADD COLUMN IF NOT EXISTS organizer_type text NOT NULL DEFAULT 'board'
        CHECK (organizer_type IN ('board','resident')),
    ADD COLUMN IF NOT EXISTS minimum_attendees integer
        CHECK (minimum_attendees > 0),
    ADD COLUMN IF NOT EXISTS maximum_attendees integer
        CHECK (maximum_attendees > 0),
    ADD COLUMN IF NOT EXISTS rsvp_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS allow_guests boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS rsvp_deadline timestamptz;

CREATE TABLE IF NOT EXISTS hoa_event_rsvps (
    event_id bigint NOT NULL REFERENCES hoa_events(id) ON DELETE CASCADE,
    resident_id bigint NOT NULL REFERENCES hoa_residents(id) ON DELETE CASCADE,
    guest_count integer NOT NULL DEFAULT 0 CHECK (guest_count BETWEEN 0 AND 20),
    status text NOT NULL DEFAULT 'going' CHECK (status IN ('going','cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (event_id,resident_id)
);

CREATE INDEX IF NOT EXISTS hoa_event_rsvps_active_idx
    ON hoa_event_rsvps(event_id) WHERE status='going';
COMMIT;
