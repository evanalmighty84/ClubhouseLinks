'use strict';
const pool=require('../db/db');
async function main(){
  await pool.query(`CREATE TABLE IF NOT EXISTS sales_prospect_drafts (
    id bigserial PRIMARY KEY,
    prospect_id bigint NOT NULL REFERENCES sales_prospects(id),
    recipient text NOT NULL,
    subject text NOT NULL,
    body_text text NOT NULL,
    reason text NOT NULL,
    correspondence_hash text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','sending','sent','uncertain')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    smtp_message_id text
  );
  CREATE INDEX IF NOT EXISTS sales_prospect_drafts_prospect_idx ON sales_prospect_drafts(prospect_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS sales_prospect_drafts_status_idx ON sales_prospect_drafts(status,created_at DESC);`);
  console.log('Prospect assistant migration complete');
}
main().catch(e=>{console.error(e.code||e.name);process.exitCode=1;}).finally(()=>pool.end());
