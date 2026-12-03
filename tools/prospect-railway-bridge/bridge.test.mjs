import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { run,validate } from './bridge.mjs';
const pdf=Buffer.from('%PDF-1.4\n%%EOF\n');
const metadata={filename:'test.pdf',bytes:pdf.length,sha256:createHash('sha256').update(pdf).digest('hex')};
const blob_sha='a'.repeat(40);
const hash='b'.repeat(32);
const job={action:'send_with_attachment',confirm_send:true,confirm_attachment:true,prospect_id:'40',recipient:'test@example.com',subject:'PDF test',text:'Testing PDF.',reason:'Internal test',provider:'zeptomail',transactional:true,correspondence_hash:hash,attachment:{...metadata,blob_sha},expires_at:new Date(Date.now()+10*60000).toISOString()};
const env={PROSPECT_API_SECRET:'fake',PROSPECT_SEND_SECRET:'fake',REPORT_GITHUB_TOKEN:'fake',BRIDGE_SEND_ENABLED:'true'};
function mock(options={}){
  const calls=[];
  const meta=options.textOnly?[]:[metadata];
  const d={id:'1',prospect_id:'40',recipient:job.recipient,subject:job.subject,body_text:job.text,status:'pending',attachment_manifest:meta};
  const fetcher=async(url,opts)=>{
    const path=new URL(url).pathname;
    const body=opts.body===undefined?undefined:JSON.parse(opts.body);
    calls.push({path,method:opts.method,body});
    let response;
    if(path.endsWith('/integrations/status'))response={sending_enabled:true,zeptomail_smtp_configured:true,attachment_protocol:options.old?undefined:1,max_pdf_bytes:8*1024*1024};
    else if(path.endsWith('/ClubhouseLinks-Private-Reports'))response={private:!options.public,full_name:'evanalmighty84/ClubhouseLinks-Private-Reports'};
    else if(path.includes('/git/blobs/'))response={sha:blob_sha,size:pdf.length,encoding:'base64',content:(options.corrupt?Buffer.from(pdf.toString().replace('1.4','1.5')):pdf).toString('base64')};
    else if(path.endsWith('/correspondence'))response={correspondence_hashes:{[job.recipient]:hash}};
    else if(path.endsWith('/40/drafts'))response=options.omitManifest?{...d,attachment_manifest:undefined}:d;
    else if(path.endsWith('/drafts/1'))response={...d,status:'approved',attachment_manifest:options.approvalMismatch?[]:meta};
    else if(path.endsWith('/drafts/1/send'))response={status:'sent',smtp_accepted:true,draft_id:'1',message_id:'mock',attachment_manifest:meta};
    else throw Error('Unexpected path '+path);
    return {ok:true,json:async()=>response};
  };
  return {calls,fetcher};
}
test('attachment send uses verified bytes and binds manifest through every step',async()=>{
  const {calls,fetcher}=mock();
  const result=await run(job,env,fetcher);
  assert.equal(result.status,'smtp_accepted');
  assert.deepEqual(result.attachment_manifest,[metadata]);
  const draft=calls.find(x=>x.path.endsWith('/40/drafts'));
  const approve=calls.find(x=>x.method==='PATCH');
  const send=calls.find(x=>x.path.endsWith('/send'));
  assert.deepEqual(draft.body.attachment_manifest,[metadata]);
  assert.deepEqual(approve.body.attachment_manifest,[metadata]);
  assert.deepEqual(send.body.attachments,[{metadata,content_base64:pdf.toString('base64')}]);
});
for(const [name,opts,pattern] of [
  ['old backend',{old:true},/protocol/],
  ['public storage',{public:true},/private/],
  ['corrupt blob',{corrupt:true},/content mismatch/],
  ['missing draft manifest',{omitManifest:true},/draft response/],
  ['approval mismatch',{approvalMismatch:true},/Approval mismatch/]
]){
  test(name+' blocks SMTP',async()=>{
    const {calls,fetcher}=mock(opts);
    await assert.rejects(run(job,env,fetcher),pattern);
    assert.equal(calls.some(x=>x.path.endsWith('/send')),false);
  });
}
test('text-only path works without attachment protocol',async()=>{
  const {calls,fetcher}=mock({textOnly:true,old:true});
  const {attachment,confirm_attachment,...plain}=job;
  const result=await run({...plain,action:'send'},env,fetcher);
  assert.equal(result.status,'smtp_accepted');
  assert.equal(calls.some(x=>x.path.includes('/git/blobs/')),false);
  assert.equal(calls.find(x=>x.path.endsWith('/send')).body.attachments,undefined);
});
test('explicit PDF approval and expiry required',()=>{
  assert.throws(()=>validate({...job,confirm_attachment:false}),/Explicit PDF/);
  assert.throws(()=>validate({...job,action:'send'}),/send_with_attachment/);
  assert.throws(()=>validate({...job,expires_at:new Date(0).toISOString()}),/expired/);
});
const src=readFileSync(new URL('../../functions/routes/prospectAssistantRoutes.js',import.meta.url),'utf8');
const router={get(){},post(){},patch(){}};
const ctx={Buffer,module:{exports:{}},require(name){if(name==='express')return{Router:()=>router};if(name==='crypto')return{createHash,timingSafeEqual(){}};if(name==='../db/db')return {};throw Error('Unexpected require '+name);}};
vm.runInNewContext(src+'\nmodule.exports={manifest,sameManifest,pdfAttachments};',ctx);
const h=ctx.module.exports;
test('backend accepts exact PDF and blocks missing, altered, invalid and oversize PDF',()=>{
  const approved=h.manifest([metadata]);
  const good={metadata,content_base64:pdf.toString('base64')};
  assert.equal(h.pdfAttachments(approved,[good])[0].content.toString(),pdf.toString());
  assert.throws(()=>h.pdfAttachments(approved,[]),/Missing/);
  assert.throws(()=>h.pdfAttachments(approved,[{...good,content_base64:Buffer.from(pdf.toString().replace('1.4','1.5')).toString('base64')}]),/content mismatch/);
  assert.throws(()=>h.manifest([{...metadata,filename:'../test.pdf'}]),/metadata/);
  assert.throws(()=>h.manifest([{...metadata,bytes:9*1024*1024}]),/metadata/);
  assert.equal(h.sameManifest(approved,[{sha256:metadata.sha256,bytes:metadata.bytes,filename:metadata.filename}]),true);
  assert.equal(h.sameManifest(approved,[]),false);
  assert.equal(h.pdfAttachments([],[]).length,0);
});
