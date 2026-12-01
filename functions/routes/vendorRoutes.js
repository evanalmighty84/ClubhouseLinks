const express = require('express');
const router = express.Router();

const {
    loginVendor,
    getVendorProfile,
    registerVendorDevice,
    unregisterVendorDevice,
    getVendorServiceRequests,
    getVendorServiceRequest,
    markVendorServiceRequestViewed,
    updateVendorServiceRequestStatus,
    getVendorCompletedProjects,
    updateVendorLogo,
    switchSupportResident,
    clearSupportResident,
    searchSupportResidents
} = require('../controllers/vendorController');

/*
 * This router is intended to be mounted at:
 *
 * /server/resident_function/api/vendors
 */

router.post(
    '/login',
    loginVendor
);

router.get(
    '/:vendorId/profile',
    getVendorProfile
);

router.post(
    '/:vendorId/devices',
    registerVendorDevice
);
router.post(
    "/:vendorId/support-residents/search",
    searchSupportResidents
);
router.post(
    "/:vendorId/support-resident",
    switchSupportResident
);

router.delete(
    "/:vendorId/support-resident",
    clearSupportResident
);

router.delete(
    '/:vendorId/devices',
    unregisterVendorDevice
);

router.get(
    '/:vendorId/service-requests',
    getVendorServiceRequests
);

router.get(
    '/:vendorId/service-requests/:requestId',
    getVendorServiceRequest
);

router.patch(
    '/:vendorId/service-requests/:requestId/viewed',
    markVendorServiceRequestViewed
);

router.patch(
    '/:vendorId/service-requests/:requestId/status',
    updateVendorServiceRequestStatus
);


router.get(
    "/:vendorId/completed-projects",
    getVendorCompletedProjects
);
router.patch(
    "/:vendorId/logo",
    updateVendorLogo
);
const {rateLimit: supportAdminRateLimit} = require("express-rate-limit");
const {issueSupportAdmin} = require("../controllers/communityEventAttendance");
router.post("/:vendorId/support-admin/session", supportAdminRateLimit({windowMs:15*60*1000,limit:10,standardHeaders:"draft-8",legacyHeaders:false}), issueSupportAdmin);
// Read-only support preview; never issues a vendor login or registers a device.
router.post("/:vendorId/support-vendors/search", supportAdminRateLimit({windowMs:15*60*1000,limit:30,standardHeaders:"draft-8",legacyHeaders:false}), async (req,res) => {
    try {
        const pool = require("../db/db");
        const crypto = require("crypto");
        const key = process.env.SUPPORT_ADMIN_KEY || "";
        const supplied = String(req.body?.admin_key || "");
        const hash = value => crypto.createHash("sha256").update(value).digest();
        if (req.params.vendorId !== "35" || key.length < 32 ||
            !crypto.timingSafeEqual(hash(key), hash(supplied))) {
            return res.status(403).json({success:false,error:"Administrator verification required."});
        }
        const device = String(req.body?.device_token || "").trim().toLowerCase();
        if (!/^[a-f0-9]{32,256}$/.test(device)) return res.status(403).json({success:false,error:"Authorized device required."});
        const auth = await pool.query(`SELECT 1 FROM hoa_vendor_devices d JOIN hoa_vendors v ON v.id=d.vendor_id
            WHERE v.id=35 AND v.active=TRUE AND v.can_support_residents=TRUE AND d.active=TRUE
            AND d.support_device=TRUE AND d.device_token=$1 LIMIT 1`,[device]);
        if (!auth.rows.length) return res.status(403).json({success:false,error:"Authorized device required."});
        const term = String(req.body?.search || "").trim().slice(0,100);
        if (term.length < 2) return res.json({success:true,vendors:[]});
        const {rows} = await pool.query(`SELECT v.id,v.company_name,v.contact_name,v.category,v.logo_url,v.description,
            COALESCE((SELECT json_agg(json_build_object('id',n.id,'name',n.name,'city',n.city,'state',n.state) ORDER BY n.name)
            FROM hoa_neighborhoods n WHERE n.active=TRUE AND (n.id=v.neighborhood_id OR EXISTS
            (SELECT 1 FROM hoa_community_vendors cv WHERE cv.vendor_id=v.id AND cv.neighborhood_id=n.id AND cv.active=TRUE))), '[]'::json) AS communities
            FROM hoa_vendors v WHERE v.active=TRUE AND (v.id::text=$1 OR strpos(lower(v.company_name),lower($1))>0
            OR strpos(lower(coalesce(v.contact_name,'')),lower($1))>0) ORDER BY v.company_name LIMIT 25`,[term]);
        res.set("Cache-Control","no-store");
        return res.json({success:true,vendors:rows});
    } catch (e) {
        console.error("Vendor support preview:",e.name);
        return res.status(500).json({success:false,error:"Unable to load vendor previews."});
    }
});
module.exports = router;
