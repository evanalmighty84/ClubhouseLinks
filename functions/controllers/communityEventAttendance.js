"use strict";
const pool = require("../db/db");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

const issuer = "clubhouse-links-events";
const audience = "hoa-events";
function problem(res, status, error) { return res.status(status).json({success:false,error}); }

// Called only AFTER Twilio has verified possession of this phone.
async function issueEventToken(phone, residentId) {
    const secret = process.env.JWT_SECRET || "";
    if (secret.length < 32 || !Number.isSafeInteger(Number(residentId)) || Number(residentId)<1) return null;
    const digits = String(phone).replace(/\D/g,"").slice(-10);
    if (digits.length !== 10) return null;
    const result = await pool.query(
        `SELECT id, neighborhood_id FROM hoa_residents
          WHERE id=$1 AND approval_status='approved'
          AND RIGHT(REGEXP_REPLACE(COALESCE(phone,''),'[^0-9]','','g'),10)=$2`,
        [Number(residentId),digits]);
    if (!result.rows.length) return null;
    const row = result.rows[0];
    return jwt.sign({scope:"hoa:events",neighborhood_id:row.neighborhood_id},secret,
      {subject:String(row.id),algorithm:"HS256",issuer,audience,expiresIn:"1h"});
}

// Vendor 35 administrative access is deliberately separate from ordinary support.
async function supportDeviceAuthorized(deviceId) {
    const {rows} = await pool.query(`SELECT vd.id FROM hoa_vendor_devices vd
        JOIN hoa_vendors v ON v.id=vd.vendor_id
        WHERE vd.id=$1 AND v.id=35 AND v.active=TRUE AND v.can_support_residents=TRUE
          AND vd.active=TRUE AND vd.support_device=TRUE`,[deviceId]);
    return rows.length === 1;
}
async function issueSupportAdmin(req,res) {
    try {
        if (String(req.params.vendorId)!=="35") return problem(res,403,"Administrator access is unavailable.");
        const secret=process.env.JWT_SECRET||"";
        const key=process.env.SUPPORT_ADMIN_KEY||"";
        if(secret.length<32||key.length<32) return problem(res,503,"Administrator verification is not configured.");
        const supplied=String(req.body?.admin_key||"");
        const hash=v=>crypto.createHash("sha256").update(v).digest();
        if(!crypto.timingSafeEqual(hash(supplied),hash(key))) return problem(res,403,"Administrator verification failed.");
        const device=String(req.body?.device_token||"").trim().toLowerCase();
        const residentId=Number(req.body?.resident_id);
        if(!/^[a-f0-9]{32,256}$/.test(device)||!Number.isSafeInteger(residentId)||residentId<1)
            return problem(res,400,"Invalid device or resident.");
        const {rows}=await pool.query(`SELECT vd.id AS device_id,r.id,r.neighborhood_id,r.board_of_directors
          FROM hoa_vendor_devices vd JOIN hoa_vendors v ON v.id=vd.vendor_id
          CROSS JOIN hoa_residents r
          WHERE v.id=35 AND v.active=TRUE AND v.can_support_residents=TRUE
          AND vd.active=TRUE AND vd.support_device=TRUE AND vd.device_token=$1
          AND r.id=$2 AND r.approval_status='approved' AND r.neighborhood_id IS NOT NULL LIMIT 1`,[device,residentId]);
        if(!rows.length) return problem(res,403,"Authorized support device and approved resident required.");
        const row=rows[0];
        const claims={neighborhood_id:row.neighborhood_id,support_vendor_id:35,support_device_id:String(row.device_id)};
        const sign=(scope,iss,aud)=>jwt.sign({...claims,scope},secret,{subject:String(row.id),algorithm:"HS256",issuer:iss,audience:aud,expiresIn:"15m"});
        return res.json({success:true,event_access_token:sign("hoa:events",issuer,audience),
            board_access_token:row.board_of_directors===true?sign("hoa:roster","clubhouse-links-board","hoa-roster"):null});
    }catch(e){console.error("Support admin verification:",e.name);return problem(res,500,"Unable to verify administrator access.");}
}
async function requireEventActor(req,res,next) {
    try {
        const secret=process.env.JWT_SECRET||"";
        if(secret.length<32) return problem(res,503,"Event verification is not configured.");
        const match=/^Bearer (\S+)$/.exec(req.get("Authorization")||"");
        if(!match) return problem(res,401,"Verify your resident phone before changing events.");
        let claims;
        try { claims=jwt.verify(match[1],secret,{algorithms:["HS256"],issuer,audience}); }
        catch (_) { return problem(res,401,"Your event verification has expired."); }
        if(claims.scope!=="hoa:events" || claims.sub!==String(req.params.residentId))
            return problem(res,403,"Event account does not match.");
        const result=await pool.query(`SELECT r.id,r.neighborhood_id,r.board_of_directors,
            n.name AS neighborhood_name,n.city,n.state
            FROM hoa_residents r JOIN hoa_neighborhoods n ON n.id=r.neighborhood_id
            WHERE r.id=$1 AND r.approval_status='approved' AND r.neighborhood_id=$2`,
            [claims.sub,claims.neighborhood_id]);
        if(!result.rows.length) return problem(res,403,"Approved neighborhood membership is required.");
        if(claims.support_vendor_id!==undefined){
            if(claims.support_vendor_id!==35 || !await supportDeviceAuthorized(claims.support_device_id)) return problem(res,403,"Administrator device is no longer authorized.");
            req.supportAdmin=true;
        }
        req.eventActor=result.rows[0];
        next();
    } catch(e) { console.error("Event authorization:",e.message); return problem(res,500,"Unable to verify event access."); }
}

function eventSettings(body) {
    const organizerType=body.organizer_type==="board"?"board":"resident";
    const parseLimit=(v)=> {
        if(v===null || v===undefined || v==="") return null;
        if(!Number.isSafeInteger(Number(v)) || Number(v)<1 || Number(v)>100000)
            throw new Error("Attendance limits must be positive whole numbers.");
        return Number(v);
    };
    const min=parseLimit(body.minimum_attendees), max=parseLimit(body.maximum_attendees);
    if(min!==null && max!==null && min>max) throw new Error("Minimum attendance cannot exceed capacity.");
    const deadline=body.rsvp_deadline ? new Date(body.rsvp_deadline) : null;
    if(deadline && !Number.isFinite(deadline.getTime())) throw new Error("Invalid RSVP deadline.");
    return {organizerType,min,max,deadline,enabled:body.rsvp_enabled!==false,guests:body.allow_guests!==false};
}

// Only aggregate counts are added to the existing public-facing event objects.
async function attachAttendance(events, neighborhoodId) {
    const ids=events.filter(e=>!e.event_source || e.event_source==="hoa_event").map(e=>e.id);
    if(!ids.length) return events;
    const available=await pool.query("SELECT to_regclass('public.hoa_event_rsvps') AS table_name");
    if(!available.rows[0].table_name) return events;
    const result=await pool.query(`SELECT e.id,e.organizer_type,e.minimum_attendees,e.maximum_attendees,
       e.rsvp_enabled,e.allow_guests,e.rsvp_deadline,
       COALESCE(SUM(1+r.guest_count) FILTER (WHERE r.status='going'),0)::integer AS attendee_count
       FROM hoa_events e LEFT JOIN hoa_event_rsvps r ON r.event_id=e.id
       WHERE e.id=ANY($1::bigint[]) AND e.neighborhood_id=$2 GROUP BY e.id`,[ids,neighborhoodId]);
    const byId=new Map(result.rows.map(e=>[String(e.id),e]));
    return events.map(e=> {
        const extra=(!e.event_source||e.event_source==="hoa_event")?byId.get(String(e.id)):null;
        return extra?{...e,...extra,id:e.id,event_source:"hoa_event"}:e;
    });
}

async function myRsvp(req,res) {
    try {
        const result=await pool.query(`SELECT r.status,r.guest_count FROM hoa_events e
         LEFT JOIN hoa_event_rsvps r ON r.event_id=e.id AND r.resident_id=$2
         WHERE e.id=$1 AND e.neighborhood_id=$3 AND e.status='published'`,
         [req.params.eventId,req.eventActor.id,req.eventActor.neighborhood_id]);
        if(!result.rows.length)return problem(res,404,"Event not found.");
        return res.json({success:true,rsvp:result.rows[0]});
    }catch(e){console.error("Event RSVP read:",e.message);return problem(res,500,"Unable to load your RSVP.");}
}

async function setRsvp(req,res) {
    const status=req.body?.status;
    const guests=Number(req.body?.guest_count??0);
    if(!["going","cancelled"].includes(status)||!Number.isSafeInteger(guests)||guests<0||guests>20)
        return problem(res,400,"Choose a valid RSVP and guest count (0–20).");
    if(!/^\d+$/.test(req.params.eventId)) return problem(res,400,"Invalid event.");
    let client;
    try {
        client=await pool.connect();
        await client.query("BEGIN");
        const result=await client.query(`SELECT * FROM hoa_events
          WHERE id=$1 AND neighborhood_id=$2 AND status='published' FOR UPDATE`,
          [req.params.eventId,req.eventActor.neighborhood_id]);
        const e=result.rows[0];
        const reject=async (code,message)=>{await client.query("ROLLBACK");return problem(res,code,message);};
        if(!e) return await reject(404,"Event not found.");
        if(status==="going"){
            if(!e.rsvp_enabled || new Date(e.starts_at)<=new Date() ||
               (e.rsvp_deadline && new Date(e.rsvp_deadline)<=new Date()))
                return await reject(409,"Sign-ups are closed.");
            if(!e.allow_guests && guests>0)return await reject(400,"This event does not allow guests.");
            const count=await client.query(`SELECT COALESCE(SUM(1+guest_count),0)::integer AS total
             FROM hoa_event_rsvps WHERE event_id=$1 AND resident_id<>$2 AND status='going'`,
             [e.id,req.eventActor.id]);
            if(e.maximum_attendees!==null && count.rows[0].total+1+guests>e.maximum_attendees)
                return await reject(409,"Not enough spaces remain.");
        }
        await client.query(`INSERT INTO hoa_event_rsvps(event_id,resident_id,guest_count,status)
          VALUES($1,$2,$3,$4) ON CONFLICT(event_id,resident_id)
          DO UPDATE SET guest_count=EXCLUDED.guest_count,status=EXCLUDED.status,updated_at=NOW()`,
          [e.id,req.eventActor.id,status==="going"?guests:0,status]);
        const count=await client.query(`SELECT COALESCE(SUM(1+guest_count),0)::integer AS total
         FROM hoa_event_rsvps WHERE event_id=$1 AND status='going'`,[e.id]);
        await client.query("COMMIT");
        return res.json({success:true,attendee_count:count.rows[0].total,status});
    }catch(e){if(client)await client.query("ROLLBACK").catch(()=>{});console.error("Event RSVP:",e.message);return problem(res,500,"Unable to save RSVP.");}
    finally{if(client)client.release();}
}

function optionalEventActor(req,res,next) {
    if(!req.get("Authorization")) return next();
    return requireEventActor(req,res,next);
}

async function attendees(req,res) {
    if (!/^\d+$/.test(req.params.eventId)) return problem(res,400,"Invalid event.");
    try {
        const event=await pool.query("SELECT id FROM hoa_events WHERE id=$1 AND neighborhood_id=$2 AND status='published'",[req.params.eventId,req.eventActor.neighborhood_id]);
        if(!event.rows.length)return problem(res,404,"Event not found.");
        // Named signups are management information, not a public resident directory.
        // Approved members may see confirmed attendees in their own community.
        const {rows}=await pool.query(`SELECT CONCAT_WS(' ',r.first_name,r.last_name) AS name, s.guest_count::integer AS guest_count
          FROM hoa_event_rsvps s JOIN hoa_residents r ON r.id=s.resident_id
          WHERE s.event_id=$1 AND s.status='going' AND r.neighborhood_id=$2 AND r.approval_status='approved'
          ORDER BY r.first_name,r.last_name,r.id LIMIT 1000`,[req.params.eventId,req.eventActor.neighborhood_id]);
        res.set("Cache-Control","no-store");
        return res.json({success:true,attendees:rows});
    }catch(e){console.error("Event attendees:",e.code);return problem(res,500,"Unable to load attendees.");}
}
async function neighborSearch(req,res) {
    const q=String(req.query.q||"").trim();
    if(q.length<2||q.length>100)return problem(res,400,"Enter 2–100 characters.");
    try {
        const {rows}=await pool.query(`SELECT id::integer AS id, COALESCE(first_name,'') AS first_name,
          COALESCE(last_name,'') AS last_name, NULL::text AS address, neighborhood_id::integer AS neighborhood_id
          FROM hoa_residents WHERE neighborhood_id=$1 AND id<>$2 AND approval_status='approved'
          AND (STRPOS(LOWER(CONCAT_WS(' ',first_name,last_name)),LOWER($3))>0
          OR STRPOS(LOWER(COALESCE(address,'')),LOWER($3))>0)
          ORDER BY first_name,last_name,id LIMIT 15`,[req.eventActor.neighborhood_id,req.eventActor.id,q]);
        res.set("Cache-Control","no-store");
        return res.json({success:true,residents:rows});
    }catch(e){console.error("Neighbor search:",e.code);return problem(res,500,"Unable to search neighbors.");}
}


async function manageEvent(req,res){
 const actor=req.eventActor, id=String(req.params.eventId), b=req.body||{};
 if(!/^[1-9]\d{0,17}$/.test(id)||!['edit','cancel'].includes(b.action))return problem(res,400,'Invalid event action.');
 let client, event, committed=false;
 try{
  client=await pool.connect();await client.query('BEGIN');
  const result=await client.query("SELECT * FROM hoa_events WHERE id=$1 AND neighborhood_id=$2 AND status='published' FOR UPDATE",[id,actor.neighborhood_id]);
  const e=result.rows[0];
  const reject=async(code,msg)=>{await client.query('ROLLBACK');return problem(res,code,msg);};
  if(!e)return await reject(404,'Published event not found.');
  const owner=e.organizer_type==='resident'&&String(e.created_by_resident_id)===String(actor.id);
  const board=actor.board_of_directors===true;
  if(!(owner||(board&&(b.action==='cancel'||e.organizer_type==='board'))))return await reject(403,'You cannot manage this event.');
  if(b.action==='cancel'){
   if(b.confirm!==true||typeof b.notify!=='boolean')return await reject(400,'Confirm cancellation and notification preference.');
   await client.query("UPDATE hoa_events SET status='cancelled',rsvp_enabled=FALSE,updated_at=NOW() WHERE id=$1",[id]);
   event=e;
  }else{
   if(typeof b.title!=='string'||!b.title.trim()||b.title.length>180||typeof b.description!=='string'||b.description.length>10000||typeof b.address!=='string'||b.address.length>500)return await reject(400,'Invalid event details.');
   const start=new Date(b.starts_at),end=new Date(b.ends_at);
   if(!b.starts_at||!b.ends_at||!Number.isFinite(+start)||!Number.isFinite(+end)||end<=start)return await reject(400,'Invalid event dates.');
   let settings;try{settings=eventSettings({...e,...b});}catch(err){return await reject(400,err.message);}
   if(settings.deadline&&settings.deadline>start)return await reject(400,'RSVP deadline must precede start.');
   const {rows:[count]}=await client.query("SELECT COALESCE(SUM(1+guest_count),0)::integer AS total,COALESCE(SUM(guest_count),0)::integer AS guests FROM hoa_event_rsvps WHERE event_id=$1 AND status='going'",[id]);
   if((settings.max!==null&&settings.max<count.total)||(!settings.guests&&count.guests>0))return await reject(409,'Settings conflict with existing RSVPs.');
   await client.query("UPDATE hoa_events SET title=$2,description=$3,address=$4,starts_at=$5,ends_at=$6,minimum_attendees=$7,maximum_attendees=$8,rsvp_enabled=$9,allow_guests=$10,rsvp_deadline=$11,updated_at=NOW() WHERE id=$1",[id,b.title.trim(),b.description.trim(),b.address.trim(),start,end,settings.min,settings.max,settings.enabled,settings.guests,settings.deadline]);
  }
  await client.query('COMMIT');committed=true;
 }catch(err){if(client&&!committed)await client.query('ROLLBACK').catch(()=>{});console.error('Event management:',err.code);return problem(res,500,'Unable to update event.');}finally{if(client)client.release();}
 let notification=null;
 if(event&&b.notify&&!req.supportAdmin){try{notification=await require('../services/notificationService').notifyHoaEventPublished({eventId:event.id,neighborhoodId:actor.neighborhood_id,title:event.title,cancelled:true});}catch(err){notification={error:'Event cancelled, but notification delivery could not be confirmed.'};}}
 return res.json({success:true,status:event?'cancelled':'published',notification});
}


async function issueDirectoryToken(phone) {
 const secret=process.env.JWT_SECRET||"";
 if(secret.length<32)return null;
 const digits=String(phone).replace(/\D/g,"").slice(-10);
 if(digits.length!==10)return null;
 const {rows}=await pool.query("SELECT id,neighborhood_id FROM hoa_residents WHERE approval_status='approved' AND neighborhood_id IS NOT NULL AND RIGHT(REGEXP_REPLACE(COALESCE(phone,''),'[^0-9]','','g'),10)=$1 LIMIT 2",[digits]);
 if(rows.length!==1)return null;
 return jwt.sign({scope:"hoa:directory",neighborhood_id:rows[0].neighborhood_id},secret,{subject:String(rows[0].id),algorithm:"HS256",issuer,audience,expiresIn:"30d"});
}
async function requireDirectoryActor(req,res,next){
 const match=/^Bearer (\S+)$/.exec(req.get("Authorization")||"");
 if(!match)return problem(res,401,"Sign in to your resident account to view community information.");
 const secret=process.env.JWT_SECRET||"";
 if(secret.length<32)return problem(res,503,"Resident access is unavailable.");
 let claims;
 try{claims=jwt.verify(match[1],secret,{algorithms:["HS256"],issuer,audience});}catch(_){return problem(res,401,"Your resident session expired. Sign in again.");}
 if(claims.scope==="hoa:events")return requireEventActor(req,res,next);
 if(claims.scope!=="hoa:directory"||claims.sub!==String(req.params.residentId))return problem(res,403,"Resident account does not match.");
 try{
 const {rows}=await pool.query("SELECT id,neighborhood_id,board_of_directors FROM hoa_residents WHERE id=$1 AND neighborhood_id=$2 AND approval_status='approved'",[claims.sub,claims.neighborhood_id]);
 if(!rows.length)return problem(res,403,"Approved community membership required.");
 req.eventActor=rows[0];return next();
 }catch(e){return problem(res,500,"Unable to verify resident access.");}
}

module.exports={issueDirectoryToken,requireDirectoryActor,manageEvent,attendees,neighborSearch,issueEventToken,requireEventActor,optionalEventActor,eventSettings,attachAttendance,myRsvp,setRsvp,issueSupportAdmin,supportDeviceAuthorized};
