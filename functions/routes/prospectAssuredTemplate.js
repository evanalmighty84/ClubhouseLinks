'use strict';
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const TEMPLATE = '[template:assured-followup-v1]';
const ASSOCIA_TEMPLATE = '[template:associa-followup-v1]';
const templateFor = body => typeof body==='string' ? [TEMPLATE, ASSOCIA_TEMPLATE].find(t=>body.startsWith(t+'\n')) : undefined;
const MANUAL_SHA256 = '6663767f39d468eb6c09fbbc32fe080a142709f7c82be8a1d0b6e0cbbd2ef2f1';
const MANUAL_BYTES = 3241587;
// These are image streams in the exact reviewed PDF, not caller-controlled offsets.
// A different manual requires a new template version and reviewed asset descriptors.
const SHOTS = [
  {name:'board-dashboard', offset:498, length:759583, width:1600, height:907, alt:'Community management home dashboard'},
  {name:'resident-onboarding', offset:761366, length:359905, width:1600, height:891, alt:'Resident onboarding and directory import'},
  {name:'kickoff-event', offset:1121726, length:357230, width:1600, height:902, alt:'Community event configuration and RSVP controls'}
];
const CLOUD = 'https://res.cloudinary.com/drna15e8q/image/upload/';
const SITE = 'https://www.clubhouselinks.com/MarinaVistaEstatesHoa/';
const BANNER = CLOUD+'v1796865209/clubhouse_links_feature_graphic_1024x500_1_osmmyx.png';
const WEBSITE = CLOUD+'v1796901585/Screenshot_2026-12-10_at_5.19.36_AM_zxt3md.png';
const CONNECTIONS = CLOUD+'v1796865211/Clubhouse_Links_Community_Connections_vohj7d.png';
const POKER = CLOUD+'v1796898250/Cozy_Poker_Night_with_Friends_woftdf.png';
const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Both allowlisted templates use the same verified PDF and renderer.
const isAssured = body => Boolean(templateFor(body));
const cid = name => 'assured-followup-v1-'+name+'@clubhouselinks.com';
function ascii85(input){
  const s=input.toString('ascii').replace(/\s/g,'');
  if(!s.endsWith('~>'))throw Error('Unexpected reviewed PDF stream terminator');
  const out=Buffer.alloc(s.length*4+4);let n=0, group=0, count=0;
  for(const ch of s.slice(0,-2)){
    if(ch==='z' && count===0){out.writeUInt32BE(0,n);n+=4;continue;}
    const v=ch.charCodeAt(0)-33;
    if(v<0||v>84)throw Error('Invalid reviewed PDF stream');
    group=group*85+v;count++;
    if(count===5){if(group>0xffffffff)throw Error('Invalid PDF group');out.writeUInt32BE(group,n);n+=4;group=0;count=0;}
  }
  if(count===1)throw Error('Invalid PDF final group');
  if(count){const keep=count-1;for(let i=count;i<5;i++)group=group*85+84;if(group>0xffffffff)throw Error('Invalid PDF final group');out.writeUInt32BE(group,n);n+=keep;}
  return out.subarray(0,n);
}
const CRC_TABLE=Array.from({length:256},(_,i)=>{let c=i;for(let k=0;k<8;k++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function pngChunk(type,data){
  const name=Buffer.from(type,'ascii'),length=Buffer.alloc(4),crc=Buffer.alloc(4);length.writeUInt32BE(data.length);
  let c=0xffffffff;for(const b of name)c=CRC_TABLE[(c^b)&255]^(c>>>8);for(const b of data)c=CRC_TABLE[(c^b)&255]^(c>>>8);
  crc.writeUInt32BE((c^0xffffffff)>>>0);return Buffer.concat([length,name,data,crc]);
}
function rgbPng(rgb,width,height){
  const stride=width*3;if(rgb.length!==stride*height)throw Error('Unexpected reviewed image dimensions');
  const scan=Buffer.alloc((stride+1)*height);
  for(let y=0;y<height;y++){const start=y*stride,dest=y*(stride+1);scan[dest]=1;for(let x=0;x<stride;x++)scan[dest+1+x]=(rgb[start+x]-(x<3?0:rgb[start+x-3]))&255;}
  const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header),pngChunk('IDAT',zlib.deflateSync(scan,{level:6})),pngChunk('IEND',Buffer.alloc(0))]);
}
function assuredInlineImages(body,attachments){
  if(!isAssured(body))return [];
  const source=attachments.find(a=>Buffer.isBuffer(a.content)&&a.content.length===MANUAL_BYTES&&crypto.createHash('sha256').update(a.content).digest('hex')===MANUAL_SHA256);
  if(!source)throw Error('Assured template requires the exact approved board portal manual');
  // Only generate the screenshots actually selected in the approved draft.
  const lines=new Set(body.split(/\r?\n/));
  return SHOTS.filter(s=>lines.has('['+s.name+']')).map(s=>{
    const rgb=zlib.inflateSync(ascii85(source.content.subarray(s.offset,s.offset+s.length)),{maxOutputLength:s.width*s.height*3});
    return {filename:s.name+'.png',content:rgbPng(rgb,s.width,s.height),contentType:'image/png',contentDisposition:'inline',cid:cid(s.name)};
  });
}
function assuredHtml(body){
  const template=templateFor(body);
  if(!template)throw Error('Wrong template');
  const company=template===ASSOCIA_TEMPLATE?'Associa &bull; Principal Management Group':'Assured Management';
  const img=(src,alt)=>'<img src="'+esc(src)+'" alt="'+esc(alt)+'" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;border-radius:7px">';
  const image=(src,alt,caption)=>'<div style="margin:18px 0 22px">'+img(src,alt)+(caption?'<p style="font-size:13px;color:#50677b;margin:6px 0 0">'+esc(caption)+'</p>':'')+'</div>';
  const colors=[['#e5f4fc','#15698c'],['#f0e8fc','#703ba4'],['#fff1d9','#96580e'],['#e0faf5','#087e78'],['#fdeaf3','#a63073']];let count=0;
  const render=line=>{
    if(line==='[website-preview]')return '<div style="margin:18px 0"><a href="'+SITE+'">'+img(WEBSITE,'Marina Vista Estates community website')+'</a><p style="font-size:13px;color:#50677b">An example of a customized community website.</p><a href="'+SITE+'" style="display:inline-block;background:#17698e;color:#fff;padding:12px 18px;text-decoration:none;border-radius:5px;font-weight:bold">Explore the example community website</a></div>';
    if(line==='[community-connections]')return image(CONNECTIONS,'Clubhouse Links community connections','Neighborhood events, trusted local businesses and neighbors connecting.');
    if(line==='[poker-night]')return image(POKER,'Neighbors enjoying a poker night','Illustrative neighborhood social event.');
    const shot=SHOTS.find(s=>line==='['+s.name+']');if(shot)return image('cid:'+cid(shot.name),shot.alt,shot.alt+' — example from the board portal manual.');
    if(line.startsWith('## '))return '<h2 style="font-size:21px;color:#17698e;line-height:1.25;margin:24px 0 10px">'+esc(line.slice(3))+'</h2>';
    if(line.startsWith('• ')){const [bg,fg]=colors[count++%colors.length];const [title,...rest]=line.slice(2).split(' — ');return '<div style="margin:9px 0;padding:12px;background:'+bg+';color:'+fg+';border-radius:5px"><strong>'+esc(title)+'</strong>'+(rest.length?'<br>'+esc(rest.join(' — ')):'')+'</div>';}
    if(!line.trim())return '';
    return '<p style="margin:0 0 14px">'+esc(line)+'</p>';
  };
  return '<!doctype html><html><body style="margin:0;background:#e6f3fb"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#e6f3fb"><tr><td align="center"><table role="presentation" width="640" cellspacing="0" cellpadding="0" style="width:100%;max-width:640px;background:white;font-family:Arial,Helvetica,sans-serif;color:#153348;font-size:16px;line-height:1.55"><tr><td style="background:#121c40;color:white;padding:16px;text-align:center">'+img(BANNER,'Clubhouse Links community engagement platform')+'<p style="margin:12px 0 0;font-weight:bold">Clubhouse Links &bull; '+company+'</p></td></tr><tr><td style="padding:20px"><h1 style="font-size:25px;color:#17698e;line-height:1.2;margin:0 0 18px">Bringing neighborhoods together in 2027</h1>'+body.slice(template.length+1).split(/\r?\n/).map(render).join('')+'</td></tr><tr><td style="background:#121c40;color:#fff;text-align:center;padding:20px"><strong>Bringing neighborhoods to life.</strong><br><span style="color:#29dce9;font-size:13px">Community Events &bull; Local Businesses &bull; Neighbors Connecting</span></td></tr></table></td></tr></table></body></html>';
}
module.exports={isAssured,assuredHtml,assuredInlineImages};
