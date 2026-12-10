'use strict';
const pool=require('../db/db');
const crypto=require('crypto');
const isId=x=>/^[1-9]\d{0,17}$/.test(String(x));
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const mail=x=>typeof x==='string'&&x.length<=254&&/^[A-Za-z0-9.!#$%&'*+/=?^_{}|~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(x)&&!x.includes('..')?x.toLowerCase():null;
function phone(x){let p=String(x||'').replace(/\D/g,'');if(p.length===10)p='1'+p;return /^1\d{10}$/.test(p)?'+'+p:null;}
function respond(res){res.set('Cache-Control','private, no-store');}
function failed(res,e){console.error('Resident communications',e.code||e.name);return res.status(['42P01','42703'].includes(e.code)?503:500).json({error:'Communications unavailable; check database migration.'});}
async function history(req,res){
 respond(res);
 try{
  const result=await pool.query("SELECT c.id,c.campaign_id,c.resident_id,c.channel,c.recipient,c.subject,c.is_test,c.status,c.prepared_at,c.confirmed_at,r.first_name,r.last_name FROM hoa_resident_communications c LEFT JOIN hoa_residents r ON r.id=c.resident_id AND r.neighborhood_id=c.neighborhood_id WHERE c.neighborhood_id=$1 ORDER BY c.prepared_at DESC,c.id DESC LIMIT 1001",[req.boardNeighborhoodId]);
  // Independent of the recent history limit. Match the resident's current contact,
  // not a previous address, and never count internal tests or prepared drafts.
  const sent=await pool.query(`WITH contacts AS (
    SELECT id, 'email'::text AS channel, lower(trim(email)) AS recipient FROM hoa_residents WHERE neighborhood_id=$1 AND approval_status='approved' AND nullif(trim(email),'') IS NOT NULL
    UNION ALL
    SELECT id, 'sms'::text, '+'||'1'||right(regexp_replace(coalesce(phone,''),'[^0-9]','','g'),10) FROM hoa_residents WHERE neighborhood_id=$1 AND approval_status='approved' AND length(regexp_replace(coalesce(phone,''),'[^0-9]','','g')) IN (10,11)
  ) SELECT r.id,r.channel,COALESCE(CASE WHEN o.changed_at>=COALESCE(c.confirmed_at,'-infinity'::timestamptz) THEN o.sent ELSE c.confirmed_at IS NOT NULL END,false) AS sent,
    CASE WHEN o.changed_at>=COALESCE(c.confirmed_at,'-infinity'::timestamptz) THEN CASE WHEN o.sent THEN o.changed_at END ELSE c.confirmed_at END AS confirmed_at
    FROM contacts r
    LEFT JOIN LATERAL (SELECT max(confirmed_at) AS confirmed_at FROM hoa_resident_communications WHERE neighborhood_id=$1 AND resident_id=r.id AND channel=r.channel AND recipient=r.recipient AND is_test=FALSE AND status='sent_manual') c ON true
    LEFT JOIN LATERAL (SELECT sent,changed_at FROM hoa_resident_sent_overrides WHERE neighborhood_id=$1 AND resident_id=r.id AND channel=r.channel AND recipient=r.recipient ORDER BY changed_at DESC,id DESC LIMIT 1) o ON true`,[req.boardNeighborhoodId]);
  res.json({records:result.rows.slice(0,1000),possibly_truncated:result.rows.length>1000,resident_sent:sent.rows,announcement_receipts_supported:false});
 }catch(e){return failed(res,e);}
}
async function prepare(req,res){
 respond(res);
 const b=req.body||{},channel=b.channel,subject=typeof b.subject==='string'?b.subject.trim():'';
 if(!['email','sms'].includes(channel)||!subject||subject.length>180||/[\r\n]/.test(subject)||b.confirm_consent!==true||!uuid(b.campaign_id))return res.status(400).json({error:'Valid campaign and consent required'});
 const test=b.is_test===true;
 if(test&&(channel!=='email'||!Array.isArray(b.test_emails)||!b.test_emails.length||b.test_emails.length>5||b.test_emails.some(x=>!mail(x))))return res.status(400).json({error:'Use up to five valid test email addresses'});
 if(!test&&(!Array.isArray(b.resident_ids)||!b.resident_ids.length||b.resident_ids.length>500||b.resident_ids.some(x=>!isId(x))))return res.status(400).json({error:'Select approved residents'});
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[String(req.boardNeighborhoodId)+':'+b.campaign_id]);
  let candidates=[];
  if(test)candidates=[...new Set(b.test_emails.map(mail))].map(recipient=>({resident_id:null,recipient}));
  else{
   const ids=[...new Set(b.resident_ids.map(String))];
   const r=await db.query("SELECT id,email,phone FROM hoa_residents WHERE neighborhood_id=$1 AND approval_status='approved' AND id=ANY($2::bigint[]) ORDER BY id",[req.boardNeighborhoodId,ids]);
   if(r.rows.length!==ids.length){await db.query('ROLLBACK');return res.status(409).json({error:'Resident selection changed or is outside this community'});}
   const seen=new Set();
   for(const row of r.rows){const recipient=channel==='email'?mail(String(row.email||'').trim()):phone(row.phone);if(!recipient){await db.query('ROLLBACK');return res.status(409).json({error:'Selected resident is missing a valid contact address'});}if(!seen.has(recipient)){seen.add(recipient);candidates.push({resident_id:String(row.id),recipient});}}
  }
  const existing=await db.query("SELECT resident_id,recipient,channel,subject,is_test,status FROM hoa_resident_communications WHERE neighborhood_id=$1 AND campaign_id=$2 ORDER BY recipient",[req.boardNeighborhoodId,b.campaign_id]);
  if(existing.rows.length){
   const prior=existing.rows.map(x=>[x.resident_id==null?null:String(x.resident_id),x.recipient,x.channel,x.subject,x.is_test]);
   const expected=candidates.map(x=>[x.resident_id,x.recipient,channel,subject,test]).sort((a,b)=>a[1].localeCompare(b[1]));
   if(JSON.stringify(prior.sort((a,b)=>a[1].localeCompare(b[1])))!==JSON.stringify(expected)||existing.rows.some(x=>x.status!=='prepared')){await db.query('ROLLBACK');return res.status(409).json({error:'Campaign already exists with different recipients or was confirmed sent'});}
  }else{
   for(const c of candidates)await db.query("INSERT INTO hoa_resident_communications(neighborhood_id,campaign_id,resident_id,board_resident_id,channel,recipient,subject,is_test) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",[req.boardNeighborhoodId,b.campaign_id,c.resident_id,req.boardResidentId,channel,c.recipient,subject,test]);
  }
  await db.query('COMMIT');
  return res.status(201).json({campaign_id:b.campaign_id,status:'prepared',recipients:candidates.map(x=>x.recipient),is_test:test});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});return failed(res,e);}finally{db.release();}
}
async function confirmSent(req,res){
 respond(res);
 if(!uuid(req.params.campaignId)||req.body?.confirm_sent!==true)return res.status(400).json({error:'Explicit send confirmation required'});
 try{
  const r=await pool.query("UPDATE hoa_resident_communications SET status='sent_manual',confirmed_at=now(),confirmed_by=$3 WHERE neighborhood_id=$1 AND campaign_id=$2 AND status='prepared' RETURNING id",[req.boardNeighborhoodId,req.params.campaignId,req.boardResidentId]);
  if(!r.rowCount)return res.status(409).json({error:'No prepared campaign found or already confirmed'});
  return res.json({status:'sent_manual',confirmed:r.rowCount,delivery_verified:false});
 }catch(e){return failed(res,e);}
}
async function setResidentSent(req,res){
 respond(res);
 const b=req.body||{},id=req.params.residentId;
 if(!isId(id)||!['email','sms'].includes(b.channel)||typeof b.sent!=='boolean')return res.status(400).json({error:'Invalid resident sent status'});
 try{
  const {rows:[r]}=await pool.query("SELECT r.id,r.email,r.phone FROM hoa_residents r JOIN hoa_neighborhoods n ON n.id=r.neighborhood_id WHERE r.id=$1 AND r.neighborhood_id=$2 AND r.approval_status='approved' AND n.onboarding_complete=FALSE",[id,req.boardNeighborhoodId]);
  if(!r)return res.status(409).json({error:'Resident unavailable or onboarding is complete'});
  const recipient=b.channel==='email'?mail(String(r.email||'').trim()):phone(r.phone);
  if(!recipient)return res.status(400).json({error:'Add a valid contact address first'});
  const {rows:[record]}=await pool.query("INSERT INTO hoa_resident_sent_overrides(neighborhood_id,resident_id,channel,recipient,sent,changed_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING sent,changed_at",[req.boardNeighborhoodId,id,b.channel,recipient,b.sent,req.boardResidentId]);
  return res.json(record);
 }catch(e){return failed(res,e);}
}
module.exports={history,prepare,confirmSent,setResidentSent};
