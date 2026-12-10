'use strict';
const pool=require('../db/db');
const boardEvents=require('./hoaBoardMemberController');
const attendance=require('./communityEventAttendance');
const {announcementFeed}=require('./communitySiteController');
const fail=(res,e)=>{console.error('Desktop board operation:',e.code||e.name);return res.status(500).json({error:'Unable to complete board operation'});};
function privateResponse(res){res.set('Cache-Control','private, no-store');}
async function dashboard(req,res){
  privateResponse(res);
  try{
    const id=req.boardNeighborhoodId;
    const [vendors,events,contacts,announcements]=await Promise.all([
      pool.query(`SELECT v.id,COALESCE(p.details->>'company_name',v.company_name) AS company_name,COALESCE(p.details->>'category',v.category) AS category,COALESCE(p.details->>'website',v.website) AS website,COALESCE(p.details->>'description',v.description) AS description,COALESCE(p.details->>'logo_url',v.logo_url) AS logo_url,COALESCE(p.details->>'contact_name',v.contact_name) AS contact_name,COALESCE(p.details->>'email',v.email) AS email,COALESCE(p.details->>'phone',v.phone) AS phone FROM hoa_vendors v LEFT JOIN hoa_board_vendor_preferences p ON p.vendor_id=v.id AND p.neighborhood_id=$1
        WHERE v.active=TRUE AND COALESCE(p.removed,FALSE)=FALSE AND (v.neighborhood_id=$1 OR EXISTS(SELECT 1 FROM hoa_community_vendors cv WHERE cv.vendor_id=v.id AND cv.neighborhood_id=$1 AND cv.active=TRUE))
        ORDER BY v.company_name`,[id]),
      pool.query(`SELECT e.id,e.title,e.description,e.address,e.starts_at,e.ends_at,e.status,e.image_url,COALESCE((SELECT json_agg(json_build_object('type',i.invitee_type,'id',i.invitee_id,'status',i.status,'name',CASE WHEN i.invitee_type='vendor' THEN v.company_name ELSE concat_ws(' ',r.first_name,r.last_name) END)) FROM hoa_board_event_invitees i LEFT JOIN hoa_vendors v ON i.invitee_type='vendor' AND v.id=i.invitee_id LEFT JOIN hoa_residents r ON i.invitee_type='resident' AND r.id=i.invitee_id AND r.neighborhood_id=e.neighborhood_id WHERE i.event_id=e.id),'[]'::json) AS invitees FROM hoa_events e WHERE e.neighborhood_id=$1 ORDER BY e.starts_at DESC,e.id DESC LIMIT 100`,[id]),
      pool.query(`SELECT id,first_name,last_name,phone,NULLIF(TRIM(to_jsonb(r)->>'email'),'') AS email FROM hoa_residents r
        WHERE neighborhood_id=$1 AND approval_status='approved' ORDER BY last_name,first_name,id LIMIT 500`,[id]),
      announcementFeed(id)
    ]);
    return res.json({success:true,vendors:vendors.rows,events:await attendance.attachAttendance(events.rows,id),contacts:contacts.rows,announcements});
  }catch(e){return fail(res,e);}
}
async function attendees(req,res){
  privateResponse(res);
  if(!/^[1-9][0-9]{0,17}$/.test(req.params.eventId))return res.status(400).json({error:'Invalid event'});
  try{
    const id=req.boardNeighborhoodId;
    const event=await pool.query('SELECT id FROM hoa_events WHERE id=$1 AND neighborhood_id=$2',[req.params.eventId,id]);
    if(!event.rows.length)return res.status(404).json({error:'Event not found'});
    const result=await pool.query(`SELECT r.id AS resident_id,r.first_name,r.last_name,s.guest_count,s.status FROM hoa_event_rsvps s
      JOIN hoa_events e ON e.id=s.event_id JOIN hoa_residents r ON r.id=s.resident_id
      WHERE e.id=$1 AND e.neighborhood_id=$2 AND r.neighborhood_id=$2 AND s.status='going'
      ORDER BY r.last_name,r.first_name`,[req.params.eventId,id]);
    return res.json({success:true,attendees:result.rows});
  }catch(e){return fail(res,e);}
}
async function create(req,res){
  privateResponse(res);
  try{
    const {rows}=await pool.query(`SELECT r.id,r.neighborhood_id,r.board_of_directors,n.name AS neighborhood_name,n.city,n.state
       FROM hoa_residents r JOIN hoa_neighborhoods n ON n.id=r.neighborhood_id
       WHERE r.id=$1 AND r.neighborhood_id=$2 AND r.board_of_directors=TRUE AND r.approval_status='approved' AND n.active=TRUE`,[req.boardResidentId,req.boardNeighborhoodId]);
    if(rows.length!==1)return res.status(403).json({error:'Board access required'});
    req.eventActor=rows[0];
    req.params.residentId=String(req.boardResidentId);
    req.body={...req.body,organizer_type:'board'};
    req.desktopBoard=true;
    return boardEvents.createEvent(req,res);
  }catch(e){return fail(res,e);}
}
async function getOnboarding(req,res){
 privateResponse(res);
 try{const {rows:[r]}=await pool.query('SELECT onboarding_complete,onboarding_completed_at FROM hoa_neighborhoods WHERE id=$1 AND active=TRUE',[req.boardNeighborhoodId]);if(!r)return res.status(404).json({error:'Community not found'});return res.json(r);}catch(e){return fail(res,e);}
}
async function setOnboarding(req,res){
 privateResponse(res);
 if(typeof req.body?.complete!=='boolean')return res.status(400).json({error:'Completion must be true or false'});
 try{const {rows:[r]}=await pool.query('UPDATE hoa_neighborhoods SET onboarding_complete=$2,onboarding_completed_at=CASE WHEN $2 THEN COALESCE(onboarding_completed_at,now()) ELSE NULL END,onboarding_completed_by=CASE WHEN $2 THEN COALESCE(onboarding_completed_by,$3::bigint) ELSE NULL END WHERE id=$1 AND active=TRUE RETURNING onboarding_complete,onboarding_completed_at',[req.boardNeighborhoodId,req.body.complete,req.boardResidentId]);if(!r)return res.status(404).json({error:'Community not found'});return res.json(r);}catch(e){return fail(res,e);}
}
async function changeVendor(req,res){
 privateResponse(res);
 const id=req.params.vendorId,b=req.body||{},remove=b.remove===true;
 const fields=['company_name','category','contact_name','email','phone','website','description','logo_url'];
 if(!/^[1-9]\d{0,17}$/.test(String(id))||Object.keys(b).some(k=>!fields.includes(k)&&k!=='remove')||(!remove&&(!Object.keys(b).length||'remove' in b)))return res.status(400).json({error:'Invalid vendor update'});
 const details={};
 if(!remove){
  for(const k of Object.keys(b)){if(typeof b[k]!=='string'||b[k].length>(k==='description'?5000:500))return res.status(400).json({error:'Invalid '+k});details[k]=b[k].trim();}
  for(const k of ['company_name','category'])if(k in details&&!details[k])return res.status(400).json({error:'Name and category are required'});
  if(details.email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email))return res.status(400).json({error:'Invalid email'});
  for(const k of ['website','logo_url'])if(details[k]){try{const u=new URL(details[k]);if(u.protocol!=='https:'||u.username||u.password)throw Error();}catch{return res.status(400).json({error:k+' must be an HTTPS URL'});}}
 }
 try{
  const result=await pool.query("INSERT INTO hoa_board_vendor_preferences(neighborhood_id,vendor_id,details,removed,updated_by) SELECT $1,v.id,$3::jsonb,$4,$5 FROM hoa_vendors v WHERE v.id=$2 AND v.active=TRUE AND (v.neighborhood_id=$1 OR EXISTS(SELECT 1 FROM hoa_community_vendors cv WHERE cv.vendor_id=v.id AND cv.neighborhood_id=$1 AND cv.active=TRUE)) ON CONFLICT(neighborhood_id,vendor_id) DO UPDATE SET details=hoa_board_vendor_preferences.details||EXCLUDED.details,removed=EXCLUDED.removed,updated_by=EXCLUDED.updated_by,updated_at=now() WHERE hoa_board_vendor_preferences.removed=FALSE RETURNING vendor_id",[req.boardNeighborhoodId,id,JSON.stringify(details),remove,req.boardResidentId]);
  if(!result.rowCount)return res.status(404).json({error:'Vendor not assigned or already removed'});
  return res.json({success:true});
 }catch(e){return fail(res,e);}
}

async function editEvent(req,res){
 privateResponse(res);
 const b=req.body||{},id=req.params.eventId;
 if(!/^[1-9]\d{0,17}$/.test(id)||typeof b.title!=='string'||!b.title.trim()||b.title.length>180||typeof b.description!=='string'||b.description.length>10000||typeof b.address!=='string'||b.address.length>500||!b.starts_at||!b.ends_at)return res.status(400).json({error:'Invalid event details'});
 const start=new Date(b.starts_at),end=new Date(b.ends_at);
 if(!Number.isFinite(+start)||!Number.isFinite(+end)||end<=start)return res.status(400).json({error:'End time must follow start time'});
 let settings;try{settings=attendance.eventSettings(b);}catch(e){return res.status(400).json({error:e.message});}
 if(settings.deadline&&settings.deadline>start)return res.status(400).json({error:'RSVP deadline must be before the event'});
 let client;
 try{
 client=await pool.connect();await client.query('BEGIN');
 const {rows:[old]}=await client.query("SELECT id FROM hoa_events WHERE id=$1 AND neighborhood_id=$2 AND organizer_type='board' AND status='published' FOR UPDATE",[id,req.boardNeighborhoodId]);
 if(!old){await client.query('ROLLBACK');return res.status(404).json({error:'Published board event not found'});}
 const {rows:[count]}=await client.query("SELECT COALESCE(SUM(1+guest_count),0)::integer AS total, COALESCE(SUM(guest_count),0)::integer AS guests FROM hoa_event_rsvps WHERE event_id=$1 AND status='going'",[id]);
 if((settings.max!==null&&settings.max<count.total)||(!settings.guests&&count.guests>0)){await client.query('ROLLBACK');return res.status(409).json({error:'New settings conflict with existing RSVPs'});}
 const {rows:[event]}=await client.query("UPDATE hoa_events SET title=$3,description=$4,address=$5,starts_at=$6,ends_at=$7,minimum_attendees=$8,maximum_attendees=$9,rsvp_enabled=$10,allow_guests=$11,rsvp_deadline=$12 WHERE id=$1 AND neighborhood_id=$2 RETURNING id,title,starts_at,ends_at",[id,req.boardNeighborhoodId,b.title.trim(),b.description.trim(),b.address.trim(),start,end,settings.min,settings.max,settings.enabled,settings.guests,settings.deadline]);
 await client.query('COMMIT');return res.json({success:true,event});
 }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});return fail(res,e);}finally{if(client)client.release();}
}
async function remindEvent(req,res){
 privateResponse(res);
 if(!/^[1-9]\d{0,17}$/.test(req.params.eventId)||req.body?.confirm!==true)return res.status(400).json({error:'Confirm event notification first'});
 try{
 const {rows:[e]}=await pool.query("SELECT e.id,e.title,e.starts_at,n.name FROM hoa_events e JOIN hoa_neighborhoods n ON n.id=e.neighborhood_id WHERE e.id=$1 AND e.neighborhood_id=$2 AND e.organizer_type='board' AND e.status='published' AND e.ends_at>now()",[req.params.eventId,req.boardNeighborhoodId]);
 if(!e)return res.status(404).json({error:'Current or upcoming board event not found'});
 const summary=await require('../services/notificationService').notifyHoaEventPublished({eventId:e.id,neighborhoodId:req.boardNeighborhoodId,neighborhoodName:e.name,boardResidentId:req.boardResidentId,title:e.title,startsAt:e.starts_at,reminder:true});
 return res.json({success:true,summary});
 }catch(e){return fail(res,e);}
}
module.exports={dashboard,attendees,create,getOnboarding,setOnboarding,changeVendor,editEvent,remindEvent};
