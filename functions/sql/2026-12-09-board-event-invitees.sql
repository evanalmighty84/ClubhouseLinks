BEGIN;
CREATE TABLE IF NOT EXISTS hoa_board_event_invitees (
 event_id bigint NOT NULL REFERENCES hoa_events(id) ON DELETE CASCADE,
 invitee_type text NOT NULL CHECK(invitee_type IN ('resident','vendor')),
 invitee_id bigint NOT NULL,
 status text NOT NULL DEFAULT 'selected' CHECK(status IN ('selected','invited','accepted','declined')),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(event_id,invitee_type,invitee_id)
);
COMMIT;
