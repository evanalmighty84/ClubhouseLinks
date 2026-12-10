'use strict';
const express=require('express');
const crypto=require('crypto');
const {isAssured,assuredHtml,assuredInlineImages}=require('./prospectAssuredTemplate');
const pool=require('../db/db');
const router=express.Router();
const equal=(a,b)=>crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(),crypto.createHash('sha256').update(b).digest());
function auth(write=false){return (req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(process.env.PROSPECT_PIPELINE_ENABLED!=='true')return res.status(503).json({error:'Pipeline disabled'});
  const admin=process.env.PROSPECT_API_SECRET;
  const read=process.env.PROSPECT_READ_SECRET;
  if((admin&&equal(req.get('X-Prospect-Secret')||'',admin))||(!write&&read&&equal(req.get('X-Prospect-Read-Secret')||'',read)))return next();
  return res.status(401).json({error:'Unauthorized'});
};}
const wrap=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){console.error('Prospect assistant',e.code||e.name);res.status(['42P01','42703'].includes(e.code)?503:500).json({error:'Prospect assistant operation failed'});}};
const id=v=>typeof v==='string'&&/^[1-9][0-9]{0,17}$/.test(v);
const valid=(req,res,next)=>id(req.params.id)?next():res.status(400).json({error:'Invalid id'});
const email=v=>typeof v==='string'&&v.length<=254&&/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(v)?v.trim().toLowerCase():null;
// Only an exact, explicitly approved PDF may be attached; no paths or URLs reach SMTP.
const MAX_PDF_BYTES=8*1024*1024;
function manifest(value){
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>1)throw Error('Invalid attachment manifest');
  return value.map(a=>{
    if(!a||typeof a!=='object'||Object.keys(a).sort().join(',')!=='bytes,filename,sha256'||typeof a.filename!=='string'||! /^[A-Za-z0-9][A-Za-z0-9_. -]{0,119}\.pdf$/i.test(a.filename)||!Number.isInteger(a.bytes)||a.bytes<5||a.bytes>MAX_PDF_BYTES||typeof a.sha256!=='string'||! /^[a-f0-9]{64}$/.test(a.sha256))throw Error('Invalid PDF metadata');
    return {filename:a.filename,bytes:a.bytes,sha256:a.sha256};
  });
}
// No schema change: bind the reviewed CC list to the existing 32-character draft fingerprint.
function ccList(value,to){
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>5)throw Error('Invalid CC list');
  const seen=new Set([to]);
  return value.map(c=>{
    if(!c||typeof c!=='object'||Object.keys(c).sort().join(',')!=='correspondence_hash,email,prospect_id'||!email(c.email)||email(c.email)!==c.email||seen.has(c.email)||!id(c.prospect_id)||! /^[a-f0-9]{32}$/.test(c.correspondence_hash||''))throw Error('Invalid CC recipient');
    seen.add(c.email);return {email:c.email,prospect_id:c.prospect_id,correspondence_hash:c.correspondence_hash};
  }).sort((a,b)=>a.email.localeCompare(b.email));
}
function boundHash(to,hash,cc){
  return cc.length?crypto.createHash('sha256').update(JSON.stringify(['prospect-cc-v1',to,hash,cc])).digest('hex').slice(0,32):hash;
}
async function ccEligible(client,list){
  for(const c of list){
    if(c.prospect_id==='3'&&c.email!=='blockhart@properhoamanage.com')return false;
    const r=await client.query("SELECT p.id FROM sales_prospects p JOIN sales_prospect_verified_recipients v ON v.prospect_id=p.id AND v.is_active=true WHERE p.id=$1 AND v.email=$2 AND p.status NOT IN ('won','lost','closed')",[c.prospect_id,c.email]);
    if(r.rowCount!==1||await fingerprint(client,c.email)!==c.correspondence_hash)return false;
  }
  return true;
}
async function lockRecipients(client,to,cc){
  for(const address of [to,...cc.map(c=>c.email)].sort())await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[address]);
}
const sameManifest=(a,b)=>JSON.stringify(manifest(a))===JSON.stringify(manifest(b));
function pdfAttachments(approved,payload){
  if(!Array.isArray(payload)||payload.length!==approved.length)throw Error('Missing or unexpected PDF');
  return approved.map((a,i)=>{
    const p=payload[i];
    if(!p||typeof p.content_base64!=='string'||p.content_base64.length!==4*Math.ceil(a.bytes/3)||!sameManifest([p.metadata],[a]))throw Error('PDF metadata mismatch');
    const bytes=Buffer.from(p.content_base64,'base64');
    if(bytes.length!==a.bytes||bytes.toString('base64')!==p.content_base64||bytes.subarray(0,5).toString()!=='%PDF-'||crypto.createHash('sha256').update(bytes).digest('hex')!==a.sha256)throw Error('PDF content mismatch');
    return {filename:a.filename,content:bytes,contentType:'application/pdf',contentDisposition:'attachment'};
  });
}
const eventJoin=" FROM sales_prospect_webhook_events e JOIN sales_prospect_verified_recipients v ON v.email=CASE WHEN e.event_type='incoming_email' THEN e.sender_email ELSE e.recipient_email END AND v.is_active=true WHERE e.provider IN ('zeptomail','zoho-mail','zoho-imap','prospect-smtp') ";
const eventFields="e.provider,e.event_type,e.subject,e.message_id,v.prospect_id AS prospect_id,v.email AS correspondent,e.payload->>'event_time' AS event_time,COALESCE(e.payload->>'occurred_at',e.payload->>'receivedTime',e.payload->>'event_time') AS occurred_at,left(COALESCE(e.payload->>'text',e.payload->>'summary',e.payload->>'html'),20000) AS body,e.event_key,e.payload->>'shared_event_id' AS shared_event_id,e.payload->>'engagement_scope' AS engagement_scope";
const order=" ORDER BY COALESCE(e.payload->>'occurred_at',e.payload->>'receivedTime',e.payload->>'event_time','') DESC,e.event_key DESC ";
router.get('/assistant/snapshot',auth(),wrap(async(req,res)=>{
  const prospects=await pool.query('SELECT * FROM sales_prospects ORDER BY next_followup_at NULLS LAST,id LIMIT 500');
  const events=await pool.query('SELECT '+eventFields+eventJoin+order+' LIMIT 500');
  const recipients=await pool.query('SELECT email,recipient_name,prospect_id,last_sent_at,total_emails_sent FROM sales_prospect_verified_recipients WHERE is_active=true ORDER BY email LIMIT 500');
  res.json({generated_at:new Date().toISOString(),prospects:prospects.rows,events:events.rows,verified_recipients:recipients.rows,possibly_truncated:[prospects,events,recipients].some(r=>r.rowCount===500)});
}));
router.get('/activity',auth(),wrap(async(req,res)=>{
  const limit=Number(req.query.limit||100);
  if(!Number.isInteger(limit)||limit<1||limit>500)return res.status(400).json({error:'Invalid limit'});
  const {rows}=await pool.query('SELECT '+eventFields+eventJoin+order+' LIMIT $1',[limit]);
  res.json({events:rows,limit,possibly_truncated:rows.length===limit});
}));
router.get('/:id/correspondence',auth(),valid,wrap(async(req,res)=>{
  const p=await pool.query('SELECT * FROM sales_prospects WHERE id=$1',[req.params.id]);
  if(!p.rowCount)return res.status(404).json({error:'Prospect not found'});
  const events=await pool.query('SELECT '+eventFields+eventJoin+' AND (v.prospect_id=$1 OR (v.prospect_id IS NULL AND lower(v.email)=lower($2))) '+order+' LIMIT 500',[req.params.id,p.rows[0].email]);
  const notes=await pool.query('SELECT * FROM sales_prospect_interactions WHERE prospect_id=$1 ORDER BY occurred_at DESC,id DESC LIMIT 100',[req.params.id]);
  const recipients=await pool.query('SELECT email FROM sales_prospect_verified_recipients WHERE prospect_id=$1 AND is_active=true',[req.params.id]);
  const fingerprints=Object.fromEntries(await Promise.all(recipients.rows.map(async r=>[r.email,await fingerprint(pool,r.email)])));
  res.json({prospect:p.rows[0],events:events.rows,interactions:notes.rows,correspondence_hashes:fingerprints,possibly_truncated:events.rowCount===500});
}));
router.get('/recommendations',auth(),wrap(async(req,res)=>{
  const {rows}=await pool.query("SELECT * FROM sales_prospects WHERE status NOT IN ('won','lost','closed') ORDER BY CASE WHEN next_followup_at<=now() THEN 0 ELSE 1 END, CASE WHEN priority='high' THEN 0 ELSE 1 END,next_followup_at NULLS LAST,id LIMIT 100");
  res.json({candidates:rows,method:'Due dates and priority only; review correspondence before drafting.'});
}));
router.get('/integrations/status',auth(),wrap(async(req,res)=>{
  const {rows}=await pool.query("SELECT e.provider,e.event_type,count(*)::int AS events FROM sales_prospect_webhook_events e WHERE e.provider IN ('zeptomail','zoho-mail','zoho-imap','prospect-smtp') GROUP BY e.provider,e.event_type ORDER BY e.provider,e.event_type");
  const registry=await pool.query('SELECT count(*)::int AS active FROM sales_prospect_verified_recipients WHERE is_active=true');
  res.json({event_counts:rows,verified_recipients:registry.rows[0].active,imap_configured:['PROSPECT_IMAP_HOST','PROSPECT_IMAP_USER','PROSPECT_IMAP_PASSWORD'].every(k=>!!process.env[k]),sending_enabled:process.env.PROSPECT_SEND_ENABLED==='true'&&!!process.env.PROSPECT_SEND_SECRET,zoho_smtp_configured:!!smtpConfig('zoho'),zeptomail_smtp_configured:!!smtpConfig('zeptomail'),attachment_protocol:1,cc_protocol:1,branded_templates:['marina-welcome-v1','marina-welcome-v2','assured-followup-v1','marina-vendor-followup-v1'],individual_cc_enabled:process.env.PROSPECT_INDIVIDUAL_CC_ENABLED==='true',max_pdf_bytes:MAX_PDF_BYTES,note:'Configuration and stored counts do not prove current provider connectivity.'});
}));
router.get('/drafts',auth(),wrap(async(req,res)=>{
  const {rows}=await pool.query('SELECT * FROM sales_prospect_drafts ORDER BY created_at DESC LIMIT 100');
  res.json(rows);
}));
async function fingerprint(client,recipient){
  const r=await client.query("SELECT md5(COALESCE(string_agg(provider||':'||event_key,',' ORDER BY provider,event_key),'')) AS hash FROM sales_prospect_webhook_events WHERE event_type IN ('incoming_email','outgoing_email') AND (sender_email=$1 OR recipient_email=$1)",[recipient]);
  return r.rows[0].hash;
}
// Registration requires explicit authorization and never sends mail.
router.post('/register',auth(true),wrap(async(req,res)=>{
  const b=req.body||{},to=email(b.email);
  const field=(v,max)=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
  if(b.confirm_register!==true||!to||!field(b.company_name,250)||!field(b.contact_name,250)||!['software_client','service_partner','strategic_partner','event_partner','unclassified'].includes(b.prospect_type)||!['low','medium','high'].includes(b.priority)||!['manual_prospect','manual_existing_customer'].includes(b.verified_source)||!field(b.verification_notes,2000)||['phone','notes','next_action'].some(k=>b[k]!=null&&typeof b[k]!=='string')||String(b.phone||'').length>100||String(b.notes||'').length>5000||String(b.next_action||'').length>2000)return res.status(400).json({error:'Invalid registration or missing explicit verification'});
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[to]);
    let p=await client.query('SELECT id,status FROM sales_prospects WHERE lower(email)=$1 ORDER BY id FOR UPDATE',[to]);
    const v=await client.query('SELECT prospect_id,is_active,verified_source FROM sales_prospect_verified_recipients WHERE lower(email)=$1 FOR UPDATE',[to]);
    if(p.rowCount>1||v.rowCount>1||(v.rowCount&&(!v.rows[0].is_active||!p.rowCount||String(v.rows[0].prospect_id)!==String(p.rows[0].id)))||(p.rowCount&&['won','lost','closed'].includes(p.rows[0].status))){
      await client.query('ROLLBACK');return res.status(409).json({error:'Existing recipient conflict, inactive recipient or closed prospect; manual review required'});
    }
    const created=!p.rowCount;
    if(created)p=await client.query("INSERT INTO sales_prospects(company_name,contact_name,email,phone,priority,status,prospect_type,notes,next_action) VALUES($1,$2,$3,$4,$5,'initial_contact',$6,$7,$8) RETURNING id,status",[b.company_name.trim(),b.contact_name.trim(),to,b.phone||null,b.priority,b.prospect_type,[b.notes,b.verification_notes].filter(Boolean).join('\n'),b.next_action||null]);
    const prospectId=p.rows[0].id;
    if(!v.rowCount)await client.query('INSERT INTO sales_prospect_verified_recipients(email,recipient_name,prospect_id,verified_source,is_active,total_emails_sent,notes) VALUES($1,$2,$3,$4,true,0,$5)',[to,b.contact_name.trim(),prospectId,b.verified_source,b.verification_notes]);
    const hash=await fingerprint(client,to);
    await client.query('COMMIT');
    res.status(created?201:200).json({prospect_id:String(prospectId),email:to,is_active:true,created,verified_source:v.rowCount?v.rows[0].verified_source:b.verified_source,correspondence_hash:hash,mailbox_freshness:'not independently verified',sent:false});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}));
router.get('/recipient',auth(),wrap(async(req,res)=>{
  const to=email(req.query.email);
  if(!to)return res.status(400).json({error:'Invalid email'});
  const r=await pool.query('SELECT prospect_id,email,is_active,verified_source FROM sales_prospect_verified_recipients WHERE lower(email)=$1',[to]);
  if(r.rowCount!==1)return res.status(r.rowCount?409:404).json({error:'Recipient missing or ambiguous'});
  const v=r.rows[0];
  res.json({...v,prospect_id:v.prospect_id==null?null:String(v.prospect_id),correspondence_hash:await fingerprint(pool,to),mailbox_freshness:'not independently verified'});
}));
router.post('/:id/drafts',auth(true),valid,wrap(async(req,res)=>{
  const {subject,text,recipient,reason}=req.body||{};
  let attachments;try{attachments=manifest(req.body?.attachment_manifest);}catch{return res.status(400).json({error:'Invalid attachment manifest'});}
  const to=email(recipient);
  let cc;try{cc=ccList(req.body?.cc,to);}catch{return res.status(400).json({error:'Invalid CC recipients'});}
  if(!to||typeof subject!=='string'||!subject.trim()||subject.length>250||/[\r\n]/.test(subject)||typeof text!=='string'||!text.trim()||text.length>30000||typeof reason!=='string'||reason.length>3000)return res.status(400).json({error:'Invalid draft'});
  const r=await pool.query("SELECT p.id FROM sales_prospects p JOIN sales_prospect_verified_recipients v ON v.is_active=true AND (v.prospect_id=p.id OR (v.prospect_id IS NULL AND lower(p.email)=v.email)) WHERE p.id=$1 AND v.email=$2 AND p.status NOT IN ('won','lost','closed')",[req.params.id,to]);
  if(!r.rowCount)return res.status(409).json({error:'Recipient not verified for active prospect'});
  const hash=await fingerprint(pool,to);
  if(typeof req.body.correspondence_hash!=='string'||req.body.correspondence_hash!==hash)return res.status(409).json({error:'Review current correspondence before creating draft'});
  // Serialize creation per recipient, and reuse an identical draft even after a retry.
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await lockRecipients(client,to,cc);
    if(await fingerprint(client,to)!==hash||!await ccEligible(client,cc)){
      await client.query('ROLLBACK');
      return res.status(409).json({error:'Correspondence changed; review again'});
    }
    const draftHash=boundHash(to,hash,cc);
    const existing=await client.query("SELECT * FROM sales_prospect_drafts WHERE prospect_id=$1 AND recipient=$2 AND subject=$3 AND body_text=$4 AND correspondence_hash=$5 AND attachment_manifest=$6::jsonb AND status IN ('pending','approved','sending','sent','uncertain') ORDER BY id LIMIT 1",[req.params.id,to,subject.trim(),text,draftHash,JSON.stringify(attachments)]);
    if(existing.rowCount){
      await client.query('COMMIT');
      return res.status(200).json(existing.rows[0]);
    }
    const out=await client.query("INSERT INTO sales_prospect_drafts(prospect_id,recipient,subject,body_text,reason,correspondence_hash,attachment_manifest) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *",[req.params.id,to,subject.trim(),text,reason,draftHash,JSON.stringify(attachments)]);
    await client.query('COMMIT');
    res.status(201).json(out.rows[0]);
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
  finally{client.release();}
}));
router.patch('/drafts/:id',auth(true),valid,wrap(async(req,res)=>{
  const {action,subject,text}=req.body||{};
  if(!['approve','reject','edit'].includes(action))return res.status(400).json({error:'Invalid action'});
  const current=await pool.query("SELECT *,updated_at::text AS revision_timestamp FROM sales_prospect_drafts WHERE id=$1 AND status IN ('pending','approved')",[req.params.id]);
  if(!current.rowCount)return res.status(409).json({error:'Draft not editable'});
  const d=current.rows[0];
  let cc;try{cc=ccList(req.body?.cc,d.recipient);}catch{return res.status(400).json({error:'Invalid CC recipients'});}
  if(action==='approve'){
    try{
      if(!sameManifest(d.attachment_manifest,req.body?.attachment_manifest))throw Error('Mismatch');
      if((d.attachment_manifest.length||cc.length)&&(req.body.subject!==d.subject||req.body.text!==d.body_text||req.body.recipient!==d.recipient))throw Error('Message mismatch');
    }catch{return res.status(409).json({error:'Approval must match exact message and attachment manifest'});}
  }
  if(action==='edit'&&(typeof subject!=='string'||!subject.trim()||subject.length>250||/[\r\n]/.test(subject)||typeof text!=='string'||!text.trim()||text.length>30000))return res.status(400).json({error:'Invalid edit'});
  if(action==='approve'&&(boundHash(d.recipient,await fingerprint(pool,d.recipient),cc)!==d.correspondence_hash||!await ccEligible(pool,cc)))return res.status(409).json({error:'New correspondence; review and create a fresh draft'});
  const r=await pool.query("UPDATE sales_prospect_drafts SET status=$2,subject=$3,body_text=$4,updated_at=now() WHERE id=$1 AND status=$5 AND updated_at=$6 RETURNING *",[d.id,action==='approve'?'approved':action==='reject'?'rejected':'pending',action==='edit'?subject:d.subject,action==='edit'?text:d.body_text,d.status,d.revision_timestamp]);
  if(!r.rowCount)return res.status(409).json({error:'Draft changed; reload'});
  res.json(r.rows[0]);
}));
// Separate send credential is required in addition to the existing admin credential.
// A caller must explicitly approve the exact recipient, subject, body and provider.
function sendAuth(req,res,next){
  const secret=process.env.PROSPECT_SEND_SECRET;
  if(!secret||!equal(req.get('X-Prospect-Send-Secret')||'',secret))return res.status(401).json({error:'Send authorization required'});
  if(process.env.PROSPECT_SEND_ENABLED!=='true')return res.status(503).json({error:'Sending disabled'});
  next();
}
// Versioned, opt-in branded renderer. The template selector is part of the
// exact approved body_text, so existing draft/approval checks bind it too.
// No caller-supplied HTML, image URLs, or arbitrary template code is accepted.
const MARINA_WELCOME_V1 = '[template:marina-welcome-v1]';
const MARINA_WELCOME_V2 = '[template:marina-welcome-v2]';
const MARINA_VENDOR_V1 = '[template:marina-vendor-followup-v1]';
function marinaWelcomeHtml(body, balanced=false, vendor=false){
  const escape=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const base='https://clubhouselinks.com/MarinaVistaEstatesHoa/';
  const cloud='https://res.cloudinary.com/drna15e8q/image/upload/';
  const screenshot=cloud+'v1796901585/Screenshot_2026-12-10_at_5.19.36_AM_zxt3md.png';
  const poster=cloud+'v1796879335/Marina_Vista_Poolside_Sunset_Poster_iz5qxg.png';
  const logo=cloud+(balanced?'e_trim/c_pad,w_200,h_200,b_transparent/':'')+'v1785366333/Untitled_design_7_vye3px.png';
  const tha=cloud+(balanced?'e_trim/c_pad,w_200,h_200,b_white/':'')+'f_png/v1796877841/tha_nzbijg.jxl';
  const colors=[['#e5f4fc','#15698c'],['#f0e8fc','#703ba4'],['#fff1d9','#96580e'],['#e0faf5','#087e78'],['#fdeaf3','#a63073']];
  const lines=body.slice((vendor?MARINA_VENDOR_V1:balanced?MARINA_WELCOME_V2:MARINA_WELCOME_V1).length+1).split(/\r?\n/);
  let count=0;
  const render=line=>{
    if(line==='https://clubhouselinks.com/MarinaVistaEstatesHoa/')return '<p><a style="display:inline-block;background:#17698e;color:#fff;padding:13px 20px;text-decoration:none;border-radius:6px;font-weight:bold" href="'+base+'">Explore your community website</a></p>';
    if(line==='https://clubhouselinks.com/MarinaVistaEstatesHoa/board.html')return '<p><a style="display:inline-block;background:#17698e;color:#fff;padding:13px 20px;text-decoration:none;border-radius:6px;font-weight:bold" href="'+base+'board.html">Access your board portal</a></p>';
    if(line==='https://clubhouselinks.com/')return '<p><a href="https://clubhouselinks.com/">Visit Clubhouse Links</a></p>';
    if(line.startsWith('• ')){const [bg,fg]=colors[count++%colors.length];const split=line.slice(2).split(' — ');return '<div style="margin:12px 0;padding:15px;background:'+bg+';color:'+fg+';border-radius:5px"><strong>'+escape(split.shift())+'</strong>'+(split.length?'<br>'+escape(split.join(' — ')):'')+'</div>';}
    if(line==='[website-preview]')return '<a href="'+base+'"><img src="'+screenshot+'" alt="Marina Vista Estates community website" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0"></a>';
    if(line==='[clubhouse-poster]')return '<p style="text-align:center"><img src="'+poster+'" alt="Artistic Marina Vista Estates clubhouse poster" width="260" style="width:100%;max-width:260px;height:auto;border:0"></p>';
    if(line==='MARINAVISTAESTATES')return '<p style="padding:16px;background:#f0e8fc;color:#62349a;font-size:20px;font-weight:bold;overflow-wrap:anywhere">'+line+'</p>';
    if(!line.trim())return '';
    return '<p style="margin:0 0 14px">'+escape(line)+'</p>';
  };
  return '<!doctype html><html><body style="margin:0;background:#e6f3fb"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#e6f3fb"><tr><td align="center"><table role="presentation" width="640" cellspacing="0" cellpadding="0" style="width:100%;max-width:640px;background:white;font-family:Arial,Helvetica,sans-serif;color:#153348;font-size:16px;line-height:1.55"><tr><td style="background:#121c40;color:white;padding:20px;text-align:center">'+(balanced?'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="table-layout:fixed"><tr><td width="22%" align="center" valign="middle"><img src="'+logo+'" alt="Clubhouse Links logo" width="64" height="64" style="display:block;width:64px;height:64px;max-width:100%;margin:auto;border:0"></td><td width="56%" align="center" valign="middle" style="font-size:20px;line-height:1.2;font-weight:bold">Clubhouse <span style="color:#29dce9">Links</span></td><td width="22%" align="center" valign="middle"><img src="'+tha+'" alt="THA Management logo" width="64" height="64" style="display:block;width:64px;height:64px;max-width:100%;margin:auto;border:0;border-radius:6px"></td></tr></table>':'<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td width="74" align="center"><img src="'+logo+'" alt="Clubhouse Links logo" width="64" style="width:64px;height:auto"></td><td align="center" style="font-size:24px;font-weight:bold">Clubhouse <span style="color:#29dce9">Links</span></td><td width="74" align="center"><img src="'+tha+'" alt="THA Management logo" width="64" style="width:64px;height:auto"></td></tr></table>')+'<p style="margin:12px 0 0">Marina Vista Estates &bull; THA Management</p></td></tr><tr><td style="padding:20px"><h1 style="font-size:25px;color:#17698e;line-height:1.2;margin:0 0 18px">'+(vendor?'Marina Vista Estates | Vendor Partnership':'Welcome to your new community management portal!')+'</h1>'+lines.map(render).join('')+'</td></tr><tr><td style="background:#121c40;color:#fff;text-align:center;padding:20px"><strong>Bringing neighborhoods to life.</strong><br><span style="color:#29dce9;font-size:13px">Community Events &bull; Local Businesses &bull; Neighbors Connecting</span></td></tr></table></td></tr></table></body></html>';
}
function prospectPlainText(body){
  if(!isAssured(body)&&!body.startsWith(MARINA_WELCOME_V1+'\n')&&!body.startsWith(MARINA_WELCOME_V2+'\n')&&!body.startsWith(MARINA_VENDOR_V1+'\n'))return body;
  return body.split(/\r?\n/).filter(line=>!/^\[(?:template:[^\]]+|poker-night|website-preview|board-dashboard|resident-onboarding|kickoff-event|community-connections|clubhouse-poster)\]$/.test(line)).map(line=>line.replace(/^## /,'')).join('\n');
}
function prospectHtml(body){
  if(isAssured(body))return assuredHtml(body);
  if(body.startsWith(MARINA_WELCOME_V1+'\n'))return marinaWelcomeHtml(body);
  if(body.startsWith(MARINA_WELCOME_V2+'\n'))return marinaWelcomeHtml(body,true);
  if(body.startsWith(MARINA_VENDOR_V1+'\n'))return marinaWelcomeHtml(body,true,true);
  if(/^\[template:/i.test(body.trimStart()))throw Error('Unknown branded email template');
  const escapeHtml=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const linkify=line=>line.split(/(https?:\/\/[^\s<>"']+)/gi).map((part,i)=>{
    if(i%2===0)return escapeHtml(part);
    const url=part.replace(/[.,;!?]+$/,'');
    const suffix=part.slice(url.length);
    try{
      const parsed=new URL(url);
      if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname||parsed.username||parsed.password)return escapeHtml(part);
      // Use descriptive anchor text for the Clubhouse Links homepage so
      // ZeptoMail can rewrite the link without changing its destination.
      const label=parsed.origin==='https://clubhouselinks.com'&&parsed.pathname==='/'&&!parsed.search&&!parsed.hash
        ? 'Visit Clubhouse Links' : url;
      return '<a href="'+escapeHtml(url)+'">'+escapeHtml(label)+'</a>'+escapeHtml(suffix);
    }catch{return escapeHtml(part);}
  }).join('');
  return '<!doctype html><html><body><div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#263047;">'+body.replace(/\r\n?/g,'\n').split('\n').map(linkify).join('<br>')+'</div></body></html>';
}
function smtpConfig(provider){
  const prefix=provider==='zeptomail'?'ZEPTOMAIL':'PROSPECT_ZOHO';
  const env=process.env;
  const host=env[prefix+'_SMTP_HOST'],user=env[prefix+'_SMTP_USER'],pass=env[prefix+'_SMTP_PASSWORD'];
  const from=email(env[prefix+'_FROM_EMAIL']);
  const port=Number(env[prefix+'_SMTP_PORT']||587);
  if(!host||!user||!pass||!from||![465,587].includes(port))return null;
  return {from,options:{host,port,secure:port===465,requireTLS:port===587,auth:{user,pass},tls:{minVersion:'TLSv1.2',rejectUnauthorized:true},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000}};
}
router.post('/drafts/:id/send',auth(true),sendAuth,valid,wrap(async(req,res)=>{
  const {recipient,subject,text,provider='zoho',transactional=false,confirm_send}=req.body||{};
  if(confirm_send!==true||!['zoho','zeptomail'].includes(provider)||!email(recipient)||typeof subject!=='string'||typeof text!=='string')return res.status(400).json({error:'Explicit confirmation of exact message required'});
  if(provider==='zeptomail'&&(transactional!==true||process.env.PROSPECT_ZEPTO_TRANSACTIONAL_ENABLED!=='true'))return res.status(400).json({error:'ZeptoMail is restricted to eligible transactional correspondence'});
  const config=smtpConfig(provider);
  if(!config)return res.status(503).json({error:'SMTP configuration incomplete'});
  const nodemailer=require('nodemailer');
  const transport=nodemailer.createTransport(config.options);
  const client=await pool.connect();
  let d,attachments,cc,renderedHtml;
  try{
    await client.query('BEGIN');
    const current=await client.query('SELECT * FROM sales_prospect_drafts WHERE id=$1 FOR UPDATE',[req.params.id]);
    d=current.rows[0];
    if(!d||d.status!=='approved'||d.recipient!==recipient||d.subject!==subject||d.body_text!==text){
      await client.query('ROLLBACK');return res.status(409).json({error:'Approved draft does not match or was already processed'});
    }
    try{
      cc=ccList(req.body?.cc,d.recipient);
      if(!sameManifest(d.attachment_manifest,req.body?.attachment_manifest))throw Error('Manifest mismatch');
      attachments=pdfAttachments(manifest(d.attachment_manifest),req.body?.attachments===undefined?[]:req.body.attachments);
    }catch{
      await client.query('ROLLBACK');return res.status(409).json({error:'Approved PDF missing or does not match'});
    }
    // Inline assets for the new versioned template are derived only from the
    // checksum-verified, explicitly approved manual; no caller paths or URLs.
    try{attachments.push(...assuredInlineImages(d.body_text,attachments));}
    catch{await client.query('ROLLBACK');return res.status(409).json({error:'Approved Assured board portal manual required for inline screenshots'});}
    try{renderedHtml=prospectHtml(d.body_text);if(/^\[template:/i.test(d.body_text.trimStart())&&(!renderedHtml.includes('<img ')||/\[template:|\[(?:website-preview|community-connections|poker-night|board-dashboard|resident-onboarding|kickoff-event|clubhouse-poster)\]/.test(renderedHtml)))throw Error('Incomplete branded rendering');}
    catch{await client.query('ROLLBACK');return res.status(409).json({error:'Branded email rendering failed; no email sent'});}
    await lockRecipients(client,d.recipient,cc);
    const eligible=await client.query("SELECT p.id FROM sales_prospects p JOIN sales_prospect_verified_recipients v ON v.prospect_id=p.id AND v.is_active=true WHERE p.id=$1 AND v.email=$2 AND p.status NOT IN ('won','lost','closed')",[d.prospect_id,d.recipient]);
    const duplicate=await client.query("SELECT id FROM sales_prospect_drafts WHERE id<>$1 AND recipient=$2 AND subject=$3 AND body_text=$4 AND status IN ('sending','sent','uncertain') LIMIT 1",[d.id,d.recipient,d.subject,d.body_text]);
    if(!eligible.rowCount||duplicate.rowCount||boundHash(d.recipient,await fingerprint(client,d.recipient),cc)!==d.correspondence_hash||!await ccEligible(client,cc)){
      await client.query('ROLLBACK');return res.status(409).json({error:'Recipient unavailable, duplicate message, or correspondence changed'});
    }
    // Brittany specifically requested all partnership correspondence through her.
    if(String(d.prospect_id)==='3'&&d.recipient!=='blockhart@properhoamanage.com'){
      await client.query('ROLLBACK');return res.status(409).json({error:'Use preferred partnership contact'});
    }
    await client.query("UPDATE sales_prospect_drafts SET status='sending',updated_at=now() WHERE id=$1",[d.id]);
    await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
  finally{client.release();}
  // Opt-in ZeptoMail split envelopes. The existing atomic draft claim is
  // deliberately never released for an automatic retry, even after a partial
  // success. Each accepted copy is durably recorded before the next SMTP call.
  if(provider==='zeptomail' && cc.length && process.env.PROSPECT_INDIVIDUAL_CC_ENABLED==='true'){
    const recipients=[{email:d.recipient,prospect_id:d.prospect_id,role:'to'},...cc.map(c=>({...c,role:'cc'}))];
    const acceptedCopies=[];
    let activeCopy=null;
    try{
      for(let i=0;i<recipients.length;i++){
        const c=recipients[i];
        const copyId='<prospect-draft-'+d.id+'-copy-'+i+'@'+config.from.split('@')[1]+'>';
        activeCopy=c.email;
        const info=await transport.sendMail({
          from:{name:process.env.ZEPTOMAIL_FROM_NAME||'Evan Ligon | Clubhouse Links',address:config.from},
          to:d.recipient,cc:cc.map(x=>x.email),replyTo:config.from,
          envelope:{from:config.from,to:[c.email]},messageId:copyId,
          subject:d.subject,html:renderedHtml,...(isAssured(d.body_text)?{}:{text:prospectPlainText(d.body_text)}),
          headers:{'X-TM-OPEN-TRACK':'true','X-TM-CLICK-TRACK':'true'},
          attachments,disableFileAccess:true,disableUrlAccess:true
        });
        const accepted=Array.isArray(info.accepted)?info.accepted.map(x=>String(x).toLowerCase()):[];
        if(accepted.length!==1||accepted[0]!==c.email||(info.rejected||[]).length)throw Error('Copy acceptance uncertain');
        const smtpId=info.messageId||copyId;
        const db=await pool.connect();
        try{
          await db.query('BEGIN');
          const payload={text:d.body_text,occurred_at:new Date().toISOString(),direction:'outgoing',smtp_provider:provider,draft_id:d.id,attachment_manifest:d.attachment_manifest,cc:cc.map(x=>x.email),recipient_role:c.role,engagement_scope:'individual_copy',smtp_copy_id:copyId};
          const key=c.role==='to'?'draft:'+d.id:'draft:'+d.id+':cc:'+crypto.createHash('sha256').update(c.email).digest('hex');
          const recorded=await db.query("INSERT INTO sales_prospect_webhook_events(provider,event_key,payload,prospect_id,event_type,recipient_email,sender_email,subject,message_id) VALUES('prospect-smtp',$1,$2::jsonb,$3,'outgoing_email',$4,$5,$6,$7) ON CONFLICT(provider,event_key) DO NOTHING",[key,JSON.stringify(payload),c.prospect_id,c.email,config.from,d.subject,smtpId]);
          if(recorded.rowCount!==1)throw Error('Copy already recorded; manual reconciliation required');
          const updated=await db.query("UPDATE sales_prospect_verified_recipients SET last_sent_at=now(),total_emails_sent=total_emails_sent+1,last_message_id=$2,updated_at=now() WHERE email=$1 AND is_active=true",[c.email,smtpId]);
          if(updated.rowCount!==1)throw Error('Recipient registry changed');
          await db.query('COMMIT');
        }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
        acceptedCopies.push({email:c.email,message_id:smtpId});
        activeCopy=null;
      }
      const finished=await pool.query("UPDATE sales_prospect_drafts SET status='sent',sent_at=now(),updated_at=now(),smtp_message_id=$2 WHERE id=$1 AND status='sending'",[d.id,acceptedCopies[0].message_id]);
      if(finished.rowCount!==1)throw Error('Draft finalization uncertain');
      return res.json({draft_id:d.id,status:'sent',smtp_accepted:true,provider,message_id:acceptedCopies[0].message_id,attachment_manifest:d.attachment_manifest,accepted_recipients:acceptedCopies.map(c=>c.email),recipient_copies:acceptedCopies,cc_tracking:'individual_copy'});
    }catch(e){
      console.error('Prospect split send uncertain',e.code||e.name,'draft',d.id,'recorded copies',acceptedCopies.length);
      await pool.query("UPDATE sales_prospect_drafts SET status='uncertain',updated_at=now() WHERE id=$1 AND status='sending'",[d.id]).catch(()=>{});
      return res.status(502).json({draft_id:d.id,error:'Split send incomplete or uncertain; inspect provider and recorded copies before any retry. Do not resend the whole draft.',recorded_accepted_recipients:acceptedCopies.map(c=>c.email),uncertain_recipient:activeCopy});
    }finally{transport.close();}
  }
  // Once claimed, any ambiguous SMTP or persistence failure blocks automatic retry.
  const messageId='<prospect-draft-'+d.id+'@'+config.from.split('@')[1]+'>';
  try{
    const info=await transport.sendMail({from:provider==='zeptomail'?{name:process.env.ZEPTOMAIL_FROM_NAME||'Evan Ligon | Clubhouse Links',address:config.from}:config.from,to:d.recipient,...(cc.length?{cc:cc.map(c=>c.email)}:{}),subject:d.subject,html:renderedHtml,...(provider==='zeptomail'?{headers:{'X-TM-OPEN-TRACK':'true','X-TM-CLICK-TRACK':'true'}}:{text:prospectPlainText(d.body_text)}),messageId,attachments,disableFileAccess:true,disableUrlAccess:true});
    const accepted=new Set(Array.isArray(info.accepted)?info.accepted.map(x=>String(x).toLowerCase()):[]);
    if(![d.recipient,...cc.map(c=>c.email)].every(a=>accepted.has(a))||(info.rejected||[]).length)throw Error('Recipient acceptance uncertain');
    const db=await pool.connect();
    try{
      await db.query('BEGIN');
      await db.query("UPDATE sales_prospect_drafts SET status='sent',sent_at=now(),updated_at=now(),smtp_message_id=$2 WHERE id=$1 AND status='sending'",[d.id,info.messageId||messageId]);
      const payload={text:d.body_text,occurred_at:new Date().toISOString(),direction:'outgoing',smtp_provider:provider,draft_id:d.id,attachment_manifest:d.attachment_manifest,cc:cc.map(c=>c.email),recipient_role:'to'};
      await db.query("INSERT INTO sales_prospect_webhook_events(provider,event_key,payload,prospect_id,event_type,recipient_email,sender_email,subject,message_id) VALUES('prospect-smtp',$1,$2::jsonb,$3,'outgoing_email',$4,$5,$6,$7) ON CONFLICT(provider,event_key) DO NOTHING",['draft:'+d.id,JSON.stringify(payload),d.prospect_id,d.recipient,config.from,d.subject,info.messageId||messageId]);
      for(const c of cc){
        await db.query("INSERT INTO sales_prospect_webhook_events(provider,event_key,payload,prospect_id,event_type,recipient_email,sender_email,subject,message_id) VALUES('prospect-smtp',$1,$2::jsonb,$3,'outgoing_email',$4,$5,$6,$7) ON CONFLICT(provider,event_key) DO NOTHING",['draft:'+d.id+':cc:'+crypto.createHash('sha256').update(c.email).digest('hex'),JSON.stringify({...payload,recipient_role:'cc'}),c.prospect_id,c.email,config.from,d.subject,info.messageId||messageId]);
      }
      if(provider==='zeptomail')await db.query("UPDATE sales_prospect_verified_recipients SET last_sent_at=now(),total_emails_sent=total_emails_sent+1,last_message_id=$2,updated_at=now() WHERE email=ANY($1::text[])",[[d.recipient,...cc.map(c=>c.email)],info.messageId||messageId]);
      await db.query('COMMIT');
    }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
    res.json({draft_id:d.id,status:'sent',smtp_accepted:true,provider,message_id:info.messageId||messageId,attachment_manifest:d.attachment_manifest,accepted_recipients:[d.recipient,...cc.map(c=>c.email)]});
  }catch(e){
    console.error('Prospect send uncertain',e.code||e.name);
    await pool.query("UPDATE sales_prospect_drafts SET status='uncertain',updated_at=now() WHERE id=$1 AND status='sending'",[d.id]).catch(()=>{});
    res.status(502).json({draft_id:d.id,error:'Send outcome uncertain; inspect provider before any retry'});
  }finally{transport.close();}
}));
module.exports=router;
