// routes/hoaResidentRoutes.js
const express = require("express");

const router = express.Router();
const eventAttendance = require("../controllers/communityEventAttendance");
const { getCommunityPublicContent, getResidentAnnouncements } =
    require('../controllers/communitySiteController');

// Public published-only feed for explicitly approved community sites.
router.get('/community-sites/:slug', getCommunityPublicContent);

// Guest preview: only explicitly curated official sample events in the demo neighborhood.
router.get('/demo-events', async (req, res) => {
    try {
        const pool = require('../db/db');
        const { rows } = await pool.query(
            `SELECT e.id, e.title, e.description, e.address, e.starts_at, e.ends_at,
                     e.image_url, e.status, e.organizer_type, e.minimum_attendees,
                     e.maximum_attendees, FALSE AS rsvp_enabled,
                     'hoa_event' AS event_source
              FROM hoa_events e
              JOIN hoa_neighborhoods n ON n.id=e.neighborhood_id
              WHERE n.id=100 AND n.name='Clubhouse Links Demo' AND n.active=TRUE
                AND e.status='published' AND e.organizer_type='board'
                AND e.created_by_resident_id IS NULL
                AND e.title IN ('Neighborhood Movie Night','Neighborhood Game Night',
                                'Food Truck Friday','Spring Ice Cream Social')
                AND e.ends_at >= NOW()
              ORDER BY e.starts_at, e.id LIMIT 12`);
        res.set('Cache-Control', 'public, max-age=60');
        return res.json({success:true, events:rows.map(e => ({...e,id:Number(e.id)}))});
    } catch (err) {
        console.error('Demo event feed:', err.message);
        return res.status(500).json({success:false,error:'Unable to load sample events.'});
    }
});


// Vendor-facing public event feed: official board events only, matching public community site visibility.
// No resident-created events, RSVP identities, or private account data are returned.
router.get('/vendor-public-events/:vendorId', async (req,res) => {
    const id=Number(req.params.vendorId);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({success:false,error:'Invalid vendor'});
    try {
        const pool=require('../db/db');
        const {rows}=await pool.query(`SELECT e.id,e.title,e.description,e.address,e.starts_at,e.ends_at,
            e.image_url,e.status,e.organizer_type,e.minimum_attendees,e.maximum_attendees,
            FALSE AS rsvp_enabled,'hoa_event' AS event_source,n.name AS neighborhood_name,n.city,n.state
            FROM hoa_events e JOIN hoa_neighborhoods n ON n.id=e.neighborhood_id
            JOIN hoa_vendors v ON v.id=$1 AND v.active=TRUE
            WHERE n.active=TRUE AND n.id<>100 AND e.status='published' AND e.organizer_type='board'
            AND e.ends_at>=NOW() AND (n.id=v.neighborhood_id OR EXISTS
            (SELECT 1 FROM hoa_community_vendors cv WHERE cv.vendor_id=v.id AND cv.neighborhood_id=n.id AND cv.active=TRUE))
            ORDER BY n.name,e.starts_at,e.id LIMIT 100`,[id]);
        res.set('Cache-Control','no-store');
        return res.json({success:true,events:rows.map(e=>({...e,id:Number(e.id)}))});
    } catch(err) {
        console.error('Vendor public events:',err.code);
        return res.status(500).json({success:false,error:'Unable to load community events.'});
    }
});

// Published HOA announcements for iOS and Android resident home screens.
router.get('/announcements/:residentId', getResidentAnnouncements);


const {
    validateInviteCode,
    signupResident,
    verifyResidentSms,
    getPendingResidents,
    approveResident,
    getResidentProfile,
    saveLicensedResidentHouseImage,
    claimLookAroundHouseJob,
    reportLookAroundHouseJob,
    probeHouseImageQueue,
    dispatchHouseImageCodemagicBuild,
    getVendors,
    deleteResidentAccount,
    registerResidentDevice,
    loginResident,
    getAddress,
    getAddressAutoComplete,
    getCompletedProjects,
    sendPhoneVerification,
    checkPhoneVerification,
    submitCompletedProject,
    updateResidentAddress,
    getResidentHomeMode,
    getStreetFairVendors,
    getResidentEvents,
    createNeighborContactRequest,
    getNeighborContactRequests,
    respondToNeighborContactRequest
} = require(
    "../controllers/residentController"
);

const {
    submitServiceRequest,
    getResidentServiceRequests
} = require(
    "../controllers/serviceRequestController"
);

router.post(
    "/validate-invite-code",
    validateInviteCode
);

router.post(
    "/signup",
    signupResident
);

router.post(
    "/verify-sms",
    verifyResidentSms
);

router.get(
    "/pending",
    getPendingResidents
);

router.post(
    "/approve/:residentId",
    approveResident
);

router.get(
    "/profile/:residentId",
    getResidentProfile
);
router.put(
    "/profile/:residentId/house-image",
    saveLicensedResidentHouseImage
);

// Internal worker API. Both endpoints require HOUSE_IMAGE_WRITE_KEY.
// Remain unavailable unless HOUSE_IMAGE_LOOKAROUND_ENABLED=yes.
router.post(
    "/internal/house-image-jobs/probe",
    probeHouseImageQueue
);
router.post(
    "/internal/house-image-jobs/:residentId/dispatch-codemagic",
    dispatchHouseImageCodemagicBuild
);
router.post(
    "/internal/house-image-jobs/claim",
    claimLookAroundHouseJob
);
router.post(
    "/internal/house-image-jobs/:residentId/report",
    reportLookAroundHouseJob
);
router.get(
    "/events/:residentId",
    eventAttendance.optionalEventActor,
    getResidentEvents
);
router.get(
    "/vendors/:residentId",
    getVendors
);

router.post(
    "/login",
    loginResident
);

router.post(
    "/address-lookup",
    getAddress
);

router.post(
    "/address-autocomplete",
    getAddressAutoComplete
);

router.get(
    "/completed-projects/:residentId",
    getCompletedProjects
);

router.post(
    "/delete-account",
    deleteResidentAccount
);

router.post(
    "/completed-projects",
    submitCompletedProject
);

router.post(
    "/:residentId/devices",
    registerResidentDevice
);

router.patch(
    "/profile/:residentId/address",
    updateResidentAddress
);

router.get(
    "/profile/:residentId/home-mode",
    getResidentHomeMode
);

router.post(
    "/send-verification",
    sendPhoneVerification
);

router.post(
    "/check-verification",
    checkPhoneVerification
);

/*
 * Resident service-request history.
 */
router.get(
    "/:residentId/service-requests",
    getResidentServiceRequests
);

/*
 * Resident service-request submission.
 */
router.post(
    "/:residentId/service-requests",
    submitServiceRequest
);
router.get(
    "/:residentId/street-fair/vendors",
    getStreetFairVendors
);
/*
 * Neighbor-to-neighbor vendor reference requests.
 *
 * Example:
 *
 * POST
 * /api/residents/925/neighbor-contact-requests
 *
 * GET
 * /api/residents/925/neighbor-contact-requests
 *
 * PATCH
 * /api/residents/960/neighbor-contact-requests/12/respond
 */


router.post(
    "/:residentId/neighbor-contact-requests",
    eventAttendance.requireDirectoryActor,
    (req,res,next)=>req.supportAdmin ? res.status(403).json({success:false,error:'Contact requests require your own verified resident account.'}) : next(),
    createNeighborContactRequest
);


router.get(
    "/:residentId/neighbor-contact-requests",
    eventAttendance.requireDirectoryActor,
    (req,res,next)=>req.supportAdmin ? res.status(403).json({success:false,error:'Contact requests require your own verified resident account.'}) : next(),
    getNeighborContactRequests
);


router.patch(
    "/:residentId/neighbor-contact-requests/:requestId/respond",
    eventAttendance.requireDirectoryActor,
    (req,res,next)=>req.supportAdmin ? res.status(403).json({success:false,error:'Contact requests require your own verified resident account.'}) : next(),
    respondToNeighborContactRequest
);




const {createEvent: createCommunityEvent} = require("../controllers/hoaBoardMemberController");
const {rateLimit: eventRateLimit} = require("express-rate-limit");
const eventWriteLimit = eventRateLimit({windowMs:60*1000,limit:30,standardHeaders:"draft-8",legacyHeaders:false});
router.post("/:residentId/community-events", eventWriteLimit, eventAttendance.requireEventActor, createCommunityEvent);
router.get("/:residentId/community-events/:eventId/rsvp", eventAttendance.requireEventActor, eventAttendance.myRsvp);
router.post("/:residentId/community-events/:eventId/rsvp", eventWriteLimit, eventAttendance.requireEventActor, eventAttendance.setRsvp);

const directoryReadLimit = eventRateLimit({windowMs:60*1000,limit:90,standardHeaders:"draft-8",legacyHeaders:false});
router.get("/:residentId/community-events/:eventId/attendees", directoryReadLimit, eventAttendance.requireDirectoryActor, eventAttendance.attendees);
router.get("/:residentId/neighbors/search", directoryReadLimit, eventAttendance.requireDirectoryActor, eventAttendance.neighborSearch);
router.get("/:residentId/neighbors/:targetId/reference-vendors", directoryReadLimit, eventAttendance.requireDirectoryActor, async(req,res)=>{
    if(req.supportAdmin)return res.status(403).json({success:false,error:"Contact requests require your own verified resident account."});
    const target=Number(req.params.targetId);
    if(!Number.isSafeInteger(target)||target<=0||target===Number(req.eventActor.id))return res.status(400).json({success:false,error:"Invalid neighbor."});
    try {
        const pool=require("../db/db");
        const {rows}=await pool.query(`SELECT DISTINCT v.id::integer AS id,v.company_name,v.category
          FROM hoa_residents r CROSS JOIN hoa_vendors v
          WHERE r.id=$1 AND r.neighborhood_id=$2 AND r.approval_status='approved' AND v.active=TRUE
          AND (EXISTS(SELECT 1 FROM hoa_resident_contractors rc WHERE rc.resident_id=r.id AND rc.vendor_id=v.id)
          OR EXISTS(SELECT 1 FROM hoa_invite_codes ic WHERE UPPER(BTRIM(ic.code))=UPPER(BTRIM(r.invite_code_used)) AND ic.vendor_id=v.id AND ic.active=TRUE))
          ORDER BY v.company_name,v.id LIMIT 100`,[target,req.eventActor.neighborhood_id]);
        res.set("Cache-Control","no-store");
        return res.json({success:true,vendors:rows});
    }catch(e){console.error("Neighbor reference vendors:",e.code);return res.status(500).json({success:false,error:"Unable to load reference vendors."});}
});

router.post("/:residentId/community-events/:eventId/manage", eventWriteLimit, eventAttendance.requireEventActor, eventAttendance.manageEvent);
module.exports = router;
