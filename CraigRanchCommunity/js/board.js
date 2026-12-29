'use strict';
document.addEventListener('DOMContentLoaded',()=>{
 const $=id=>document.getElementById(id);
 const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const date=s=>s?new Date(s).toLocaleString('en-US',{dateStyle:'medium',timeStyle:'short'}):'Date TBD';
 let data=CraigDemo.getContent(),communications=[{recipient:'Sample Resident A',channel:'email',subject:'Welcome to Craig Ranch',status:'Illustrative: confirmed sent'},{recipient:'Sample Resident B',channel:'sms',subject:'Game night reminder',status:'Illustrative: prepared'}];
 function history(){const filter=$('commFilter').value;$('commRows').innerHTML=communications.filter(x=>filter==='all'||x.channel===filter).map(x=>'<tr>'+[x.recipient,x.channel,x.subject,x.status].map(v=>'<td>'+safe(v)+'</td>').join('')+'</tr>').join('')}
 function render(){
  $('eventList').innerHTML=data.events.map((e,i)=>'<article><span class="feedBadge">Sample event</span><h3>'+safe(e.title)+'</h3><p>'+safe(e.description)+'</p><p>'+safe(date(e.starts_at))+' · '+safe(e.address||'Venue TBD')+'</p>'+(e.publicPreview?'<p class="attendanceText">RSVP counts are not available in this public preview.</p>':'<p class="attendanceText">Illustrative RSVPs: '+Number(e.rsvps||0)+'</p><button type="button" data-rsvp="'+i+'">View sample RSVP summary</button><div hidden id="rsvp-'+i+'"><p>'+Number(e.rsvps||0)+' sample signups. No actual residents are listed.</p></div>')+'</article>').join('');
  $('announcementList').innerHTML=data.announcements.map(e=>'<article><span class="feedBadge">Sample announcement</span><h3>'+safe(e.title)+'</h3><p>'+safe(e.description)+'</p></article>').join('');
  $('vendorList').innerHTML=data.vendors.map(v=>'<article><h3>'+safe(v.title)+'</h3><p>'+safe(v.description)+'</p></article>').join('');
  history();
 }
 function show(page){document.querySelectorAll('.portalPage').forEach(el=>el.hidden=el.id!=='page-'+page);document.querySelectorAll('.portalNav button').forEach(el=>el.getAttribute('data-page')===page?el.setAttribute('aria-current','page'):el.removeAttribute('aria-current'));window.scrollTo(0,0)}
 $('enter').onclick=async()=>{const button=$('enter');button.disabled=true;try{data=await CraigDemo.loadContent();$('login').hidden=true;$('portal').hidden=false;show('home');render()}finally{button.disabled=false}};
 $('logout').onclick=()=>{$('portal').hidden=true;$('login').hidden=false;$('status').textContent=''};
 $('reset').onclick=async()=>{CraigDemo.reset();data=await CraigDemo.loadContent();$('onboardingComplete').checked=false;$('onboardingStatus').textContent='Demo onboarding in progress.';render();$('status').textContent='Sample event and announcement data reset.'};
 document.addEventListener('click',e=>{const page=e.target.closest('button[data-page]');if(page)show(page.dataset.page);const r=e.target.closest('button[data-rsvp]');if(r){const panel=$('rsvp-'+r.dataset.rsvp);panel.hidden=!panel.hidden;r.setAttribute('aria-expanded',String(!panel.hidden));}});
 $('onboardingComplete').onchange=e=>$('onboardingStatus').textContent=e.target.checked?'Sample onboarding marked complete.':'Demo onboarding in progress.';
 $('desktopRefresh').onclick=async()=>{data=await CraigDemo.loadContent();render();$('status').textContent='Sample dashboard refreshed.'};
 $('eventForm').onsubmit=e=>{e.preventDefault();data.events.unshift({title:$('eventTitle').value,description:$('eventDescription').value,address:$('eventAddress').value,starts_at:$('eventStart').value,rsvps:0});CraigDemo.saveContent(data);render();e.target.reset();$('status').textContent='Sample event published to this browser preview only.';window.scrollTo(0,0)};
 $('announcementForm').onsubmit=e=>{e.preventDefault();data.announcements.unshift({title:$('annTitle').value,description:$('annDescription').value});CraigDemo.saveContent(data);render();e.target.reset();$('status').textContent='Sample announcement published to this browser preview only.';window.scrollTo(0,0)};
 $('prepareEmail').onclick=()=>{$('inviteStatus').textContent='Sample branded invitation prepared. Nothing sent.';communications.unshift({recipient:'Sample residents',channel:'email',subject:'Welcome to Craig Ranch on Clubhouse Links',status:'Demo prepared — not sent'});history()};
 $('commFilter').onchange=history;
});
