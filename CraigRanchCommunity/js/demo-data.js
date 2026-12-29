'use strict';
// Public Craig Ranch preview feed; no resident records, credentials, or write requests.
window.CraigDemo = (() => {
  const initial = {
    events:[
      {title:'Neighborhood Game Night',description:'Illustrative game night with cards, board games and opportunities to meet neighbors. Date and venue to be confirmed by CMA.',starts_at:'2027-01-23T18:00:00-06:00',address:'Sample clubhouse venue',rsvps:18},
      {title:'Spring Family Social',description:'Sample seasonal gathering for residents and their families; not an approved event listing.',starts_at:'2027-03-20T15:00:00-05:00',address:'Sample community green',rsvps:32},
      {title:'Community Food Truck Evening',description:'Example of a social event with local food vendors. All details are illustrative.',starts_at:'2027-04-17T17:30:00-05:00',address:'Sample neighborhood gathering area',rsvps:24}
    ],
    announcements:[{title:'Your 2027 calendar, connected',description:'This preview demonstrates how CMA could share board-approved events, announcements and registration information with residents. No actual Craig Ranch calendar has been imported.'},{title:'Stay connected with your community',description:'Example announcement showing how community updates can be displayed on a website and in the resident app.'}],
    vendors:[{title:'Landscaping',category:'Example category',description:'Lawn care and landscape maintenance.'},{title:'Pest Control',category:'Example category',description:'Residential service days and group pricing opportunities.'},{title:'Home Cleaning',category:'Example category',description:'Neighborhood cleaning services.'},{title:'Handyman & General Contracting',category:'Example category',description:'Home improvement and repair requests.'},{title:'Plumbing & HVAC',category:'Example category',description:'Home maintenance services.'},{title:'Pool Maintenance',category:'Example category',description:'Pool maintenance and seasonal care.'}]
  };
  const key='craig-ranch-demo-feed-v2';
  const endpoint='https://crm-function-app-5d4de511071d.herokuapp.com/server/resident_function/api/residents/community-sites/craig-ranch';
  let feed=null;
  function getContent(){try{return JSON.parse(sessionStorage.getItem(key))||structuredClone(feed||initial)}catch{return structuredClone(feed||initial)}}
  async function loadContent(){
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),8000);
    try {
      const res=await fetch(endpoint,{headers:{Accept:'application/json'},credentials:'omit',signal:controller.signal,cache:'no-store'});
      if(!res.ok) throw new Error('Preview feed unavailable');
      const body=await res.json();
      if(body.neighborhood?.name!=='Craig Ranch'||!Array.isArray(body.events)||!Array.isArray(body.announcements)) throw new Error('Incorrect preview feed');
      // The demo portal never accesses real resident data or vendor assignments.
      feed={vendors:structuredClone(initial.vendors),
        events:body.events.map(e=>({title:e.title,description:e.description,starts_at:e.starts_at,address:e.address,image_url:e.image_url,publicPreview:true})),
        announcements:body.announcements.map(a=>({title:a.title,description:a.description||a.body,image_url:a.image_url,published_at:a.published_at,publicPreview:true}))};
    } catch { feed=null; } finally { clearTimeout(timeout); }
    return getContent();
  }
  function saveContent(d){try{sessionStorage.setItem(key, JSON.stringify(d))}catch{}}
  function reset(){try{sessionStorage.removeItem(key)}catch{}}
  return {getContent,loadContent,saveContent,reset};
})();
