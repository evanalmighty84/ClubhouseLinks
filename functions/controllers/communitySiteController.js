'use strict';

// Public read-only content for approved community GitHub Pages sites. Never expose resident records, private announcements,
// unpublished event drafts, device tokens, or vendor contact information.
const pool = require('../db/db');

// Explicit public-site allowlist; never resolve arbitrary neighborhoods.
const PUBLIC_COMMUNITIES = new Map([
    ['cottonwood-creek', { id: 68, names: ['cottonwood creek'] }],
    ['crowley-park', { id: 67, names: ['crowley park', 'crowley park community association', 'crowley park hoa'] }]
]);

async function announcementFeed(neighborhoodId) {
    // Database deployments may use a different announcement table name.
    // Never publish unknown rows without a positive published flag.
    for (const table of ['hoa_announcements', 'hoa_neighborhood_announcements']) {
        const { rows: [found] } = await pool.query(
            `SELECT EXISTS (
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = $1
            ) AS present`, [table]
        );
        if (!found.present) continue;
        const { rows } = await pool.query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_schema='public' AND table_name=$1`, [table]);
        const cols = new Set(rows.map(r => r.column_name));
        const communityCol = ['neighborhood_id', 'hoa_neighborhood_id']
            .find(k => cols.has(k));
        const published = cols.has('status') ? "LOWER(a.status::text) = 'published'"
            : cols.has('is_published') ? 'a.is_published = TRUE'
            : cols.has('published') ? 'a.published = TRUE'
            : null;
        if (!communityCol || !published) continue;
        // The two table names and community columns above are fixed whitelists.
        const result = await pool.query(
            `SELECT
                COALESCE((to_jsonb(a)->>'id')::int, 0) AS id,
                COALESCE(to_jsonb(a)->>'title', to_jsonb(a)->>'headline', 'Community update') AS title,
                COALESCE(to_jsonb(a)->>'description', to_jsonb(a)->>'body',
                         to_jsonb(a)->>'message', '') AS description,
                COALESCE(to_jsonb(a)->>'body', to_jsonb(a)->>'description',
                         to_jsonb(a)->>'message', '') AS body,
                COALESCE(to_jsonb(a)->>'published_at', to_jsonb(a)->>'created_at') AS published_at,
                to_jsonb(a)->>'image_url' AS image_url
             FROM public.${table} a
             WHERE a.${communityCol} = $1 AND ${published}
             ORDER BY COALESCE(to_jsonb(a)->>'published_at',
                               to_jsonb(a)->>'created_at', '') DESC
             LIMIT 8`, [neighborhoodId]);
        return result.rows;
    }
    return [];
}

exports.getCommunityPublicContent = async (req, res) => {
    const mapping = PUBLIC_COMMUNITIES.get(req.params.slug);
    if (!mapping) return res.status(404).json({ error: 'Community site not found' });
    try {
        const community = await pool.query(
            `SELECT id, name, city, state
             FROM hoa_neighborhoods
             WHERE id = $1 AND LOWER(BTRIM(name)) = ANY($2::text[])
             LIMIT 1`,
            [mapping.id, mapping.names]);
        if (community.rows.length !== 1) {
            return res.status(404).json({
                error: 'Community neighborhood mapping needs verification'
            });
        }
        const n = community.rows[0];
        const [announcements, events, vendors] = await Promise.all([
            announcementFeed(n.id),
            pool.query(
                `SELECT title, description, address, starts_at, ends_at,
                        image_url, published_at
                 FROM hoa_events e
                 WHERE neighborhood_id=$1 AND status='published'
                   AND COALESCE(to_jsonb(e)->>'organizer_type','board')='board'
                 ORDER BY starts_at DESC LIMIT 30`, [n.id]
            ),
            pool.query(
                `SELECT v.company_name AS title, v.category,
                        v.description, v.logo_url, v.website AS url
                 FROM hoa_vendors v
                 WHERE v.active = TRUE
                   AND (
                     v.neighborhood_id = $1
                     OR EXISTS (
                       SELECT 1 FROM hoa_community_vendors cv
                       WHERE cv.vendor_id = v.id
                         AND cv.neighborhood_id = $1
                         AND cv.active = TRUE
                     )
                   )
                 ORDER BY v.company_name LIMIT 60`, [n.id]
            )
        ]);
        res.set('Cache-Control', 'public, max-age=60, s-maxage=60');
        return res.json({
            neighborhood: { name: n.name, city: n.city, state: n.state },
            announcements,
            events: events.rows,
            vendors: vendors.rows
        });
    } catch (err) {
        console.error('Community public content query failed:', err?.code || err?.message);
        return res.status(500).json({ error: 'Community feed temporarily unavailable' });
    }
};

// Preserve the existing handler for compatibility during deployment.
exports.getCottonwoodCreekPublicContent = (req, res) => {
    req.params.slug = 'cottonwood-creek';
    return exports.getCommunityPublicContent(req, res);
};

exports.getResidentAnnouncements = async (req, res) => {
    try {
        const residentId = Number(req.params.residentId);
        if (!Number.isSafeInteger(residentId) || residentId < 1) {
            return res.status(400).json({ error: 'Invalid resident ID' });
        }
        const { rows } = await pool.query(
            'SELECT neighborhood_id FROM hoa_residents WHERE id = $1 LIMIT 1',
            [residentId]
        );
        if (!rows.length) {
            return res.status(404).json({ error: 'Resident not found' });
        }
        const neighborhoodId = rows[0].neighborhood_id;
        if (!neighborhoodId) {
            return res.json({ success: true, announcements: [] });
        }
        const announcements = await announcementFeed(neighborhoodId);
        res.set('Cache-Control', 'private, no-store');
        return res.json({
            success: true,
            announcements
        });
    } catch (err) {
        console.error('Resident announcements query failed:', err?.code || err?.message);
        return res.status(500).json({ error: 'Unable to load announcements' });
    }
};
