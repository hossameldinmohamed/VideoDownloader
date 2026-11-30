// Kick, entirely from the browser: Kick's public API and its video CDN both
// allow requests from other sites (CORS), so no server is involved.
import { isMaster, parseMaster } from "./m3u8.js";
import { uuidv7Time } from "./links.js";

const API = "https://kick.com/api";

export class KickError extends Error {}

async function getJson(url, fetchFn) {
  let r;
  try {
    r = await fetchFn(url, { headers: { Accept: "application/json" } });
  } catch {
    throw new KickError("Couldn't reach Kick. Check your connection, or turn off a blocker for kick.com.");
  }
  if (r.status === 404) return null;
  if (!r.ok) throw new KickError(`Kick answered with an error (${r.status}). Try again in a minute.`);
  return r.json();
}

// "2026-11-28 21:54:07" is UTC.
const kickTime = (s) => (s ? Date.parse(s.includes("T") ? s : `${s.replace(" ", "T")}Z`) : null);

export async function kickChannel(slug, fetchFn = fetch) {
  const ch = await getJson(`${API}/v2/channels/${encodeURIComponent(slug)}`, fetchFn);
  if (!ch) throw new KickError("Couldn't find that Kick channel. Check the link or name.");
  return {
    slug: ch.slug || slug,
    name: ch.user?.username || slug,
    avatar: ch.user?.profile_pic || null,
    followers: ch.followers_count ?? null,
    live: Boolean(ch.livestream?.is_live),
  };
}

function ivsThumbs(source) {
  const base = /\/media\/hls\/master\.m3u8$/.test(source || "") ? source.replace(/\/hls\/master\.m3u8$/, "/thumbnails") : null;
  return base ? [`${base}/thumb10.jpg`, `${base}/thumb1.jpg`] : [];
}

function videoFromList(v, slug) {
  return {
    kind: "vod",
    slug,
    id: v.video?.uuid || String(v.id),
    title: v.session_title || "Kick broadcast",
    // The list only has the channel's current picture; the recording itself
    // (Amazon IVS) keeps a frame every minute or so next to the video.
    thumbnails: [...ivsThumbs(v.source), v.thumbnail?.src || v.thumbnail?.url].filter(Boolean),
    duration: v.duration ? Math.round(v.duration / 1000) : null,
    views: v.views ?? v.video?.views ?? null,
    date: kickTime(v.start_time),
    source: v.source || null,
    live: Boolean(v.is_live),
  };
}

/** Past broadcasts, newest first. A stream still going on is left out. */
export async function kickVideos(slug, fetchFn = fetch) {
  const list = (await getJson(`${API}/v2/channels/${encodeURIComponent(slug)}/videos`, fetchFn)) || [];
  return list.map((v) => videoFromList(v, slug)).filter((v) => v.source && !v.live)
    .sort((a, b) => (b.date || 0) - (a.date || 0));
}

function clipFrom(c, slug) {
  return {
    kind: "clip",
    slug: c.channel?.slug || slug,
    id: c.id,
    title: c.title || "Kick clip",
    thumbnails: [c.thumbnail_url].filter(Boolean),
    duration: c.duration ?? null,
    views: c.views ?? c.view_count ?? null,
    date: kickTime(c.created_at),
    source: c.video_url || c.clip_url || null,
    channel: c.channel?.username || null,
  };
}

export async function kickClips(slug, fetchFn = fetch) {
  const data = await getJson(`${API}/v2/channels/${encodeURIComponent(slug)}/clips?sort=date&time=all`, fetchFn);
  return (data?.clips || []).map((c) => clipFrom(c, slug)).filter((c) => c.source);
}

export async function kickClip(id, fetchFn = fetch) {
  const data = await getJson(`${API}/v2/clips/${encodeURIComponent(id)}`, fetchFn);
  if (!data?.clip) throw new KickError("Couldn't find that clip. It may have been deleted.");
  return clipFrom(data.clip, data.clip.channel?.slug);
}

/**
 * A past broadcast from its link. kick.com links now use the new UUIDv7 ids,
 * which the browser-readable API doesn't know, but a UUIDv7 holds its creation
 * time, which is the broadcast's start time: match on that.
 */
export async function kickVod(slug, id, fetchFn = fetch) {
  const t = uuidv7Time(id);
  if (t != null) {
    const list = await kickVideos(slug, fetchFn);
    let best = null;
    for (const v of list) {
      const d = Math.abs((v.date ?? Infinity) - t);
      if (d <= 120_000 && (!best || d < best.d)) best = { v, d };
    }
    if (best) return best.v;
    throw new KickError("Couldn't find that broadcast. Kick deletes past broadcasts after about 30 days, "
      + "and subscriber-only ones can't be saved.");
  }
  const v = await getJson(`${API}/v1/video/${encodeURIComponent(id)}`, fetchFn);
  if (!v?.source) throw new KickError("Couldn't find that broadcast. It may have been deleted.");
  return {
    kind: "vod",
    slug: v.livestream?.channel?.slug || slug,
    id: v.uuid || id,
    title: v.livestream?.session_title || "Kick broadcast",
    thumbnails: [...ivsThumbs(v.source), v.livestream?.thumbnail].filter(Boolean),
    duration: v.livestream?.duration ? Math.round(v.livestream.duration / 1000) : null,
    views: v.views ?? null,
    date: kickTime(v.livestream?.start_time),
    source: v.source,
    channel: v.livestream?.channel?.user?.username || null,
  };
}

/** The qualities of a broadcast or clip, best first. */
export async function kickQualities(source, fetchFn = fetch) {
  const r = await fetchFn(source);
  if (!r.ok) throw new KickError(`Kick's video server answered with an error (${r.status}).`);
  const text = await r.text();
  if (!isMaster(text)) return [{ url: source, label: "Original", height: null, bandwidth: 0 }];
  return parseMaster(text, source);
}

/** Channels whose name matches what the visitor is typing (Kick's own search, readable from a browser). */
export async function kickSearch(query, { fetchFn = fetch, signal } = {}) {
  const r = await fetchFn(`${API}/search?searched_word=${encodeURIComponent(query)}`, { headers: { Accept: "application/json" }, signal });
  if (!r.ok) return [];
  const data = await r.json();
  return (data.channels || []).filter((c) => c.slug && !c.is_banned).slice(0, 5).map((c) => ({
    slug: c.slug,
    name: c.user?.username || c.slug,
    avatar: c.user?.profile_pic || null,
    followers: c.followers_count ?? c.followersCount ?? null,
    live: Boolean(c.isLive),
  }));
}
