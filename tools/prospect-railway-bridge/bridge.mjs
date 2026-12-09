import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
const BASE = 'https://crm-function-app-5d4de511071d.herokuapp.com/server/crm_function/api/prospects';
const REPO = 'evanalmighty84/ClubhouseLinks-Private-Reports';
const MAX_PDF_BYTES=8*1024*1024;
const id = x => typeof x === 'string' && /^[1-9]\d{0,17}$/.test(x);
const mail = x => typeof x === 'string' && x.length <= 254 && /^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(x) && x === x.toLowerCase();
function ccList(job){
  const value=job.cc===undefined?[]:job.cc;
  if(!Array.isArray(value)||value.length>5)throw Error('Invalid CC list');
  const seen=new Set([job.recipient]);
  return value.map(c=>{
    if(!c||typeof c!=='object'||Object.keys(c).sort().join(',')!=='correspondence_hash,email,prospect_id'||!mail(c.email)||seen.has(c.email)||!id(c.prospect_id)||! /^[a-f0-9]{32}$/.test(c.correspondence_hash||''))throw Error('Invalid CC recipient');
    seen.add(c.email);return {email:c.email,prospect_id:c.prospect_id,correspondence_hash:c.correspondence_hash};
  }).sort((a,b)=>a.email.localeCompare(b.email));
}
function draftFingerprint(job,cc){
  return cc.length?createHash('sha256').update(JSON.stringify(['prospect-cc-v1',job.recipient,job.correspondence_hash,cc])).digest('hex').slice(0,32):job.correspondence_hash;
}
function pdfMeta(a) {
  if (!a || typeof a.filename!=='string'||! /^[A-Za-z0-9][A-Za-z0-9_. -]{0,119}\.pdf$/i.test(a.filename)||!Number.isInteger(a.bytes)||a.bytes<5||a.bytes>MAX_PDF_BYTES||typeof a.sha256!=='string'||! /^[a-f0-9]{64}$/.test(a.sha256)) throw Error('Invalid PDF metadata');
  return {filename:a.filename,bytes:a.bytes,sha256:a.sha256};
}
function manifestMatches(actual,expected) {
  if (!Array.isArray(actual)||actual.length!==expected.length) return false;
  try{return actual.every((a,i)=>JSON.stringify(pdfMeta(a))===JSON.stringify(expected[i]));}catch{return false;}
}
export function validate(job, now = Date.now()) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) throw Error('Invalid job');
  if (job.action === 'status') return;
  const expires = Date.parse(job.expires_at);
  if (!Number.isFinite(expires) || expires <= now || expires > now + 15*60*1000) throw Error('Approval expired or exceeds 15-minute lifetime');
  if (['register','lookup_recipient','review_correspondence'].includes(job.action)) {
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(job.request_id || '')) throw Error('Request ID required');
    if (!mail(job.email)) throw Error('Invalid recipient email');
    if (job.action === 'register' && (job.confirm_register !== true || typeof job.company_name !== 'string' || !job.company_name.trim() || typeof job.contact_name !== 'string' || !job.contact_name.trim() || !['manual_prospect','manual_existing_customer'].includes(job.verified_source) || typeof job.verification_notes !== 'string' || !job.verification_notes.trim())) throw Error('Explicit registration and verification required');
    return;
  }
  if (!['send','send_with_attachment'].includes(job.action) || job.confirm_send !== true || !id(job.prospect_id) || !mail(job.recipient) || !['zoho','zeptomail'].includes(job.provider)) throw Error('Invalid or unapproved send job');
  if (typeof job.subject !== 'string' || !job.subject.trim() || job.subject !== job.subject.trim() || job.subject.length > 250 || /[\r\n]/.test(job.subject) || typeof job.text !== 'string' || !job.text.trim() || job.text.length > 30000 || typeof job.reason !== 'string' || job.reason.length > 3000) throw Error('Invalid message');
  if (!/^[a-f0-9]{32}$/.test(job.correspondence_hash || '')) throw Error('Reviewed correspondence fingerprint required');
  ccList(job);
  if (job.provider === 'zeptomail' && job.transactional !== true) throw Error('ZeptoMail requires eligible transactional correspondence');
  if (job.action==='send_with_attachment') {
    if (job.confirm_attachment!==true||!job.attachment||! /^[a-f0-9]{40}$/.test(job.attachment.blob_sha||'')) throw Error('Explicit PDF approval and immutable Git blob required');
    pdfMeta(job.attachment);
  } else if (job.attachment!==undefined||job.attachments!==undefined||job.attachment_manifest!==undefined) throw Error('Use send_with_attachment for PDF messages');
}
export async function run(job, env = process.env, fetcher = fetch) {
  validate(job);
  if (!env.PROSPECT_API_SECRET) throw Error('Missing API credential');
  async function api(path, method = 'GET', body, sending = false) {
    const headers = {'X-Prospect-Secret':env.PROSPECT_API_SECRET, 'Accept':'application/json'};
    if (body !== undefined) headers['Content-Type']='application/json';
    if (sending) headers['X-Prospect-Send-Secret']=env.PROSPECT_SEND_SECRET;
    let r;
    try { r = await fetcher(BASE+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(60000)}); }
    catch { throw Error(method+' '+path+' network failure; do not automatically retry sending'); }
    if (!r.ok) throw Error(method+' '+path+' HTTP '+r.status+'; inspect Heroku before retrying');
    try { return await r.json(); } catch { throw Error(method+' '+path+' invalid response; inspect Heroku before retrying'); }
  }
  async function gh(path, method='GET', body) {
    if (!env.REPORT_GITHUB_TOKEN) throw Error('Private report credential missing');
    const r=await fetcher('https://api.github.com/repos/'+REPO+path,{method,headers:{Authorization:'Bearer '+env.REPORT_GITHUB_TOKEN,Accept:'application/vnd.github+json','Content-Type':'application/json','X-GitHub-Api-Version':'2022-11-28'},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(30000)});
    if (!r.ok) throw Error('Private repository HTTP '+r.status);
    return r.json();
  }
  async function requirePrivate(){
    const meta=await gh('');
    if (meta.private!==true||meta.full_name?.toLowerCase()!==REPO.toLowerCase()) throw Error('Repository is not verified private');
  }
  const status = await api('/integrations/status');
  if (job.action === 'status') return {action:'status',status};
  if (['register','lookup_recipient','review_correspondence'].includes(job.action)) {
    await requirePrivate();
    validate(job);
    if (job.action==='register') {
      const fields=['company_name','contact_name','email','phone','priority','prospect_type','verified_source','verification_notes','notes','next_action','confirm_register'];
      await api('/register','POST',Object.fromEntries(fields.filter(k=>job[k]!==undefined).map(k=>[k,job[k]])));
    }
    const recipient=await api('/recipient?email='+encodeURIComponent(job.email));
    if (recipient.email!==job.email || !id(String(recipient.prospect_id)) || recipient.is_active!==true) throw Error('Recipient inactive or invalid');
    const c=await api('/'+recipient.prospect_id+'/correspondence');
    if (c.possibly_truncated || c.correspondence_hashes?.[job.email]!==recipient.correspondence_hash) throw Error('Correspondence incomplete or changed during lookup');
    const events=(c.events||[]).filter(e=>e.correspondent===job.email && ['incoming_email','outgoing_email'].includes(e.event_type));
    const result={action:job.action,request_id:job.request_id,generated_at:new Date().toISOString(),prospect_id:String(recipient.prospect_id),email:job.email,is_active:true,correspondence_hash:recipient.correspondence_hash,mailbox_freshness:'not independently verified',events:events.slice(0,25).map(e=>({type:e.event_type,subject:e.subject,occurred_at:e.occurred_at,body:String(e.body||'').slice(0,4000)})),events_truncated:events.length>25,sent:false};
    const file='/contents/bridge-results/'+job.request_id+'.json';
    const existing=await fetcher('https://api.github.com/repos/'+REPO+file,{headers:{Authorization:'Bearer '+env.REPORT_GITHUB_TOKEN,Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(30000)});
    if (existing.status!==404) throw Error('Request result already exists or cannot be checked; use a new request ID');
    validate(job);
    await requirePrivate();
    await gh(file,'PUT',{message:'Publish private bridge result '+job.request_id,content:Buffer.from(JSON.stringify(result,null,2)).toString('base64')});
    return {action:job.action,request_id:job.request_id,prospect_id:result.prospect_id,published:true,sent:false};
  }
  if (env.BRIDGE_SEND_ENABLED !== 'true' || !env.PROSPECT_SEND_SECRET || status.sending_enabled !== true || status[job.provider+'_smtp_configured'] !== true) throw Error('Sending disabled or SMTP not configured');
  const cc=ccList(job), withCC=cc.length>0;
  if(withCC&&status.cc_protocol!==1)throw Error('Heroku CC protocol not available');
  for(const copy of cc){
    const registered=await api('/recipient?email='+encodeURIComponent(copy.email));
    if(registered.email!==copy.email||String(registered.prospect_id)!==copy.prospect_id||registered.is_active!==true||registered.correspondence_hash!==copy.correspondence_hash)throw Error('CC recipient verification changed');
    const reviewed=await api('/'+copy.prospect_id+'/correspondence');
    if(reviewed.possibly_truncated||reviewed.correspondence_hashes?.[copy.email]!==copy.correspondence_hash)throw Error('CC correspondence changed or incomplete');
  }
  const withPDF=job.action==='send_with_attachment';
  const metadata=withPDF?[pdfMeta(job.attachment)]:[];
  let attachments=[];
  if (withPDF) {
    if (status.attachment_protocol!==1||status.max_pdf_bytes<metadata[0].bytes) throw Error('Heroku attachment protocol not available');
    await requirePrivate();
    const blob=await gh('/git/blobs/'+job.attachment.blob_sha);
    const a=metadata[0];
    if (blob.sha!==job.attachment.blob_sha||blob.encoding!=='base64'||blob.size!==a.bytes||typeof blob.content!=='string'||blob.content.length>Math.ceil(a.bytes/3)*4*2) throw Error('Unexpected private Git blob');
    const base64=blob.content.replace(/\s/g,'');
    const bytes=Buffer.from(base64,'base64');
    if (bytes.length!==a.bytes||bytes.toString('base64')!==base64||bytes.subarray(0,5).toString()!=='%PDF-'||createHash('sha256').update(bytes).digest('hex')!==a.sha256) throw Error('Approved PDF content mismatch');
    attachments=[{metadata:a,content_base64:base64}];
    await requirePrivate();
  }
  const c = await api('/'+job.prospect_id+'/correspondence');
  if (c.possibly_truncated || c.correspondence_hashes?.[job.recipient] !== job.correspondence_hash) throw Error('Correspondence changed or incomplete; refresh and review');
  validate(job);
  const d = await api('/'+job.prospect_id+'/drafts','POST',{recipient:job.recipient,subject:job.subject,text:job.text,reason:job.reason,correspondence_hash:job.correspondence_hash,...(withCC?{cc}:{}),...(withPDF?{attachment_manifest:metadata}:{})});
  if (!id(String(d.id)) || d.recipient!==job.recipient || d.subject!==job.subject || d.body_text!==job.text || String(d.prospect_id)!==job.prospect_id || (withCC&&d.correspondence_hash!==draftFingerprint(job,cc)) || !manifestMatches(d.attachment_manifest??(withPDF?null:[]),metadata)) throw Error('Unexpected draft response');
  if (!['pending','approved'].includes(d.status)) throw Error('Draft already processed or unavailable');
  validate(job);
  const approved = await api('/drafts/'+d.id,'PATCH',{action:'approve',...(withCC?{cc}:{}),...(withPDF||withCC?{attachment_manifest:metadata,recipient:job.recipient,subject:job.subject,text:job.text}:{})});
  if (approved.status!=='approved' || String(approved.id)!==String(d.id)||approved.recipient!==job.recipient || approved.subject!==job.subject || approved.body_text!==job.text || (withCC&&approved.correspondence_hash!==draftFingerprint(job,cc)) || !manifestMatches(approved.attachment_manifest??(withPDF?null:[]),metadata)) throw Error('Approval mismatch');
  validate(job);
  const sent = await api('/drafts/'+d.id+'/send','POST',{recipient:job.recipient,subject:job.subject,text:job.text,provider:job.provider,transactional:job.transactional===true,confirm_send:true,...(withCC?{cc}:{}),...(withPDF?{attachment_manifest:metadata,attachments}:{})},true);
  if (sent.status!=='sent' || sent.smtp_accepted!==true || String(sent.draft_id)!==String(d.id)||(withCC&&(!Array.isArray(sent.accepted_recipients)||JSON.stringify([...sent.accepted_recipients].sort())!==JSON.stringify([job.recipient,...cc.map(c=>c.email)].sort())))||!manifestMatches(sent.attachment_manifest??(withPDF?null:[]),metadata)) throw Error('SMTP acceptance not verified; inspect Heroku before retrying');
  return {action:job.action,draft_id:String(d.id),prospect_id:job.prospect_id,provider:job.provider,status:'smtp_accepted',message_id:sent.message_id,...(withCC?{accepted_recipients:sent.accepted_recipients}:{}),...(withPDF?{attachment_manifest:metadata}:{})};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { const job=JSON.parse(process.env.BRIDGE_JOB_JSON || '{"action":"status"}'); console.log(JSON.stringify(await run(job))); }
  catch(e) { console.error(JSON.stringify({status:'failed',error:e instanceof SyntaxError?'Invalid job JSON':e.message})); process.exitCode=1; }
}
