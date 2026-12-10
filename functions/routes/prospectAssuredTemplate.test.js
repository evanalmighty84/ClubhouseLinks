'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {isAssured,assuredHtml,assuredInlineImages}=require('./prospectAssuredTemplate');
const body='[template:assured-followup-v1]\nHi Alex,\n<script>alert(1)</script>\n[website-preview]\n[poker-night]\n[board-dashboard]\n[resident-onboarding]\n[kickoff-event]';
test('Assured rendering uses fixed approved URLs and escapes body text',()=>{
  const html=assuredHtml(body);
  assert.ok(isAssured(body));
  assert.ok(html.includes('clubhouse_links_feature_graphic_1024x500_1_osmmyx.png'));
  assert.ok(html.includes('Cozy_Poker_Night_with_Friends_woftdf.png'));
  assert.ok(html.includes('Screenshot_2026-12-10_at_5.19.36_AM_zxt3md.png'));
  assert.ok(html.includes('https://www.clubhouselinks.com/MarinaVistaEstatesHoa/'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<script>'));
  for(const name of ['board-dashboard','resident-onboarding','kickoff-event'])assert.ok(html.includes('cid:assured-followup-v1-'+name+'@clubhouselinks.com'));
  assert.ok(!html.includes('[template:'));
});
test('existing templates and normal follow-ups do not require Assured assets',()=>{
  for(const other of ['Hi Alex','[template:marina-welcome-v1]\nHi','[template:marina-welcome-v2]\nHi']){
    assert.equal(isAssured(other),false);
    assert.deepEqual(assuredInlineImages(other,[]),[]);
  }
});
test('Assured template rejects missing or altered attachment before sending',()=>{
  assert.throws(()=>assuredInlineImages(body,[]),/exact approved/);
  assert.throws(()=>assuredInlineImages(body,[{content:Buffer.alloc(3241587)}]),/exact approved/);
});
test('extract exact screenshots from verified manual', {skip:!process.env.ASSURED_MANUAL_PDF},()=>{
  const pdf=fs.readFileSync(process.env.ASSURED_MANUAL_PDF);
  const images=assuredInlineImages(body,[{content:pdf}]);
  assert.equal(images.length,3);
  for(const [i,h] of [907,891,902].entries()){
    assert.equal(images[i].contentType,'image/png');
    assert.equal(images[i].contentDisposition,'inline');
    assert.equal(images[i].content.readUInt32BE(16),1600);
    assert.equal(images[i].content.readUInt32BE(20),h);
  }
  assert.equal(assuredInlineImages('[template:assured-followup-v1]\n[board-dashboard]',[{content:pdf}]).length,1);
});
