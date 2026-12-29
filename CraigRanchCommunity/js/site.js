'use strict';
const $ = (s) => document.querySelector(s);
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (v) => {
  try {
    const u = new URL(v);
    return ['https:', 'mailto:'].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
};
// Illustrative preview artwork for each known event topic; published feed URLs take precedence.
const previewArtwork = new Map([
  ['Clubhouse Links Community Launch', 'https://www.clubhouselinks.com/CraigRanchCommunity/assets/neighborhood.webp'],
  ['Ice Cream & Cocoa at the Pool', 'https://res.cloudinary.com/duz4vhtcn/image/upload/v1796881578/clubhouse_hoa_events/ziyojwubdmxddgbcwkz7.jpg'],
  ['Neighborhood Game Night', 'https://res.cloudinary.com/drna15e8q/image/upload/v1796898250/Cozy_Poker_Night_with_Friends_woftdf.png'],
  ['Community Food Truck Evening', 'https://res.cloudinary.com/duz4vhtcn/image/upload/v1796882141/clubhouse_hoa_events/fxce0zvc2t89mrxra5st.jpg']
]);
const announcementArtwork = new Map([
  ['Welcome to Clubhouse Links', 'https://www.clubhouselinks.com/CraigRanchCommunity/assets/logo.webp'],
  ['Stay Connected in 2027', 'https://res.cloudinary.com/drna15e8q/image/upload/v1796865211/Clubhouse_Links_Community_Connections_vohj7d.png'],
  ['Neighborhood Services & Group Savings', 'https://www.clubhouselinks.com/CraigRanchCommunity/assets/bird.webp']
]);
function sampleTitle(title){return String(title||'').replace(/^Sample:\s*/i,'');}
function renderCard(item, type) {
  const stampValue = item.starts_at || item.published_at || item.updated_at;
  const stamp = stampValue ? new Date(stampValue).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const link = safeUrl(item.url);
  const image = safeUrl(item.image_url) || safeUrl(previewArtwork.get(sampleTitle(item.title)));
  const photo = image?.startsWith('https://') ? `<img class="event-image" src="${escapeHtml(image)}" alt="" loading="lazy">` : '';
  return `<article>
    ${photo}
    <span class="meta">${type} ${escapeHtml(stamp)}</span>
    <h3>${escapeHtml(item.title || '')}</h3>
    <p>${escapeHtml(item.description || '')}</p>
    ${item.address ? `<p><strong>Location:</strong> ${escapeHtml(item.address)}</p>` : ''}
    ${link ? `<p><a class="button ghost" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Learn more</a></p>` : ''}
  </article>`;
}
// Announcements are published in PostgreSQL and supplied by the public community API.
// Keep this renderer data-driven so new announcements require no website code changes.
function renderAnnouncementCard(item) {
  const stampValue = item.published_at || item.created_at;
  const stampDate = stampValue ? new Date(stampValue) : null;
  const stamp = stampDate && !Number.isNaN(stampDate.getTime())
    ? stampDate.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    : '';
  const image = safeUrl(item.image_url) || safeUrl(announcementArtwork.get(item.title));
  const link = safeUrl(item.url);
  const isAppStore = link && new URL(link).hostname === 'apps.apple.com';
  const title = escapeHtml(item.title || 'Community announcement');
  const body = escapeHtml(item.description || item.body || '');
  const imageHtml = image?.startsWith('https://')
    ? `<div class="announcement-media"><img class="announcement-image" src="${escapeHtml(image)}" alt="${title === 'Community announcement' ? 'Community announcement' : title}" loading="lazy"></div>`
    : '';
  return `<article class="announcement-card${imageHtml ? '' : ' text-only'}">
    ${imageHtml}
    <div class="announcement-copy">
      <span class="meta">Sample announcement ${escapeHtml(stamp)}</span>
      <h3>${title}</h3>
      <p class="announcement-body">${body}</p>
      ${link ? `<a class="announcement-cta" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${isAppStore ? 'iPhone App Store' : 'Learn more'} <span aria-hidden="true">↗</span></a>` : ''}
    </div>
  </article>`;
}

function renderVendors(items) {
  if (!items.length) return '<p class="muted">No active neighborhood vendors are listed yet.</p>';
  return items.map((item) => {
    const name = item.title || item.company_name || 'Community vendor';
    const website = safeUrl(item.url);
    const logo = safeUrl(item.logo_url);
    return `<article class="vendor-card">
      ${logo?.startsWith('https://') ? `<img class="vendor-logo" src="${escapeHtml(logo)}" alt="" loading="lazy">` : ''}
      <h3>${escapeHtml(name)}</h3>
      ${item.category ? `<p class="vendor-category">${escapeHtml(item.category)}</p>` : ''}
      ${item.description ? `<p>${escapeHtml(item.description)}</p>` : ''}
      ${website?.startsWith('https://') ? `<a class="vendor-site" href="${escapeHtml(website)}" target="_blank" rel="noopener noreferrer">Visit vendor website →</a>` : ''}
    </article>`;
  }).join('');
}
function applyContent(data) {
  const site = data.site || {};
  if (site.hero_text) $('#hero-copy').textContent = site.hero_text;
  if (site.about_text) $('#about-copy').textContent = site.about_text;
  if (site.contact_url && safeUrl(site.contact_url)) $('#contact-link').href = safeUrl(site.contact_url);
  const announcements = Array.isArray(data.announcements) ? data.announcements : [];
  const events = Array.isArray(data.events) ? data.events : [];
  const vendors = Array.isArray(data.vendors) ? data.vendors : [];
  $('#announcements').innerHTML = announcements.length ? announcements.map(renderAnnouncementCard).join('') : '<p class="muted">No announcements published yet.</p>';
  $('#events-list').innerHTML = events.length ? events.map((x) => renderCard(x, 'Sample event')).join('') : '<p class="muted">No community events published yet.</p>';
  $('#resource-list').innerHTML = renderVendors(vendors);
  document.querySelectorAll('#announcements img, #events-list img').forEach(img=>{
    img.addEventListener('error',()=>{
      const media=img.closest('.announcement-media');
      if(media){media.closest('.announcement-card')?.classList.add('text-only');media.remove();}
      else img.remove();
    }, {once:true});
  });
}
function setFallback() {
  $('#announcements').innerHTML = '<div class="error-callout"><strong>Community updates will appear here.</strong><p>The community feed is temporarily unavailable. Please try again later.</p></div>';
  $('#events-list').innerHTML = '<div class="error-callout"><strong>Event publishing will appear here.</strong><p>The published events feed is temporarily unavailable. Please try again later.</p></div>';
  $('#resource-list').innerHTML = '<div class="error-callout"><strong>Community vendor directory is unavailable.</strong><p>Try again later for approved neighborhood providers.</p></div>';
}
document.addEventListener('DOMContentLoaded', async () => {
  $('#year').textContent = String(new Date().getFullYear());
  const menu = $('#menu');
  const links = $('#links');
  menu.addEventListener('click', () => {
    const open = links.classList.toggle('open');
    menu.setAttribute('aria-expanded', String(open));
  });
  applyContent(window.CraigDemo.getContent());
  applyContent(await window.CraigDemo.loadContent());
});
