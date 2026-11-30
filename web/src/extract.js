// Read the video details out of a TikTok or Instagram page. Pure functions of
// the HTML, so they're easy to test.

export class ExtractError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

function firstLine(text, max = 100) {
  const line = String(text || "").trim().split("\n")[0].trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

// ---------------------------------------------------------------- TikTok

const TIKTOK_ERRORS = {
  10204: "That TikTok video doesn't exist any more.",
  10216: "That TikTok video is private.",
  10222: "That TikTok account is private.",
};

function codecOf(name = "") {
  const n = name.toLowerCase();
  if (n.includes("h264") || n.includes("avc")) return "h264";
  if (n.includes("265") || n.includes("hev") || n.includes("bytevc1")) return "h265";
  return n || "h264";
}

export function tiktokFromHtml(html) {
  const m = html.match(/<script[^>]+id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new ExtractError("TikTok didn't send the video page. Try again in a minute.", 502);
  let detail;
  try {
    detail = JSON.parse(m[1])?.__DEFAULT_SCOPE__?.["webapp.video-detail"];
  } catch {
    throw new ExtractError("TikTok sent a page we couldn't read. Try again in a minute.", 502);
  }
  if (!detail) throw new ExtractError("That link doesn't lead to a TikTok video.");
  if (detail.statusCode && detail.statusCode !== 0) {
    throw new ExtractError(TIKTOK_ERRORS[detail.statusCode] || `TikTok won't show that video (${detail.statusMsg || detail.statusCode}).`);
  }
  const item = detail.itemInfo?.itemStruct;
  const v = item?.video;
  if (!item || !v) throw new ExtractError("That link doesn't lead to a TikTok video.");
  if (item.imagePost) throw new ExtractError("That TikTok post is a photo slideshow, not a video.");

  const formats = [];
  const seen = new Set();
  for (const b of v.bitrateInfo || []) {
    const p = b.PlayAddr || {};
    const urls = (p.UrlList || []).filter(Boolean);
    if (!urls.length || seen.has(p.Uri || urls[0])) continue;
    seen.add(p.Uri || urls[0]);
    formats.push({
      id: b.GearName || String(formats.length),
      codec: codecOf(b.CodecType),
      width: p.Width || v.width || null,
      height: p.Height || v.height || null,
      size: Number(p.DataSize) || null,
      bitrate: b.Bitrate || 0,
      urls,
    });
  }
  if (!formats.length && v.playAddr) {
    formats.push({ id: "play", codec: codecOf(v.codecType), width: v.width || null, height: v.height || null,
      size: null, bitrate: v.bitrate || 0, urls: [v.playAddr] });
  }
  if (!formats.length) throw new ExtractError("TikTok didn't include a video file for that post. Try again in a minute.", 502);
  // H.264 first: it plays everywhere. Then the sharpest.
  formats.sort((a, b) => (a.codec === "h264" ? 0 : 1) - (b.codec === "h264" ? 0 : 1)
    || (b.height || 0) - (a.height || 0) || b.bitrate - a.bitrate);

  const author = item.author || {};
  return {
    platform: "tiktok",
    id: item.id,
    title: firstLine(item.desc) || `TikTok by @${author.uniqueId || "unknown"}`,
    author: author.uniqueId ? `@${author.uniqueId}` : null,
    authorName: author.nickname || null,
    thumbnail: v.cover || v.originCover || null,
    duration: v.duration || null,
    date: item.createTime ? Number(item.createTime) * 1000 : null,
    formats,
  };
}

// ---------------------------------------------------------------- Instagram

function findKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 40) return undefined;
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  for (const value of Object.values(obj)) {
    const found = findKey(value, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function igVideo(media, fallback) {
  const versions = (media?.video_versions || []).filter((x) => x?.url);
  if (!versions.length) return null;
  // Instagram lists the best first (type 101); sizes are only on the post.
  const best = versions.find((x) => x.width) ? [...versions].sort((a, b) => (b.width || 0) - (a.width || 0))[0] : versions[0];
  return {
    url: best.url,
    width: best.width || media.original_width || fallback?.original_width || null,
    height: best.height || media.original_height || fallback?.original_height || null,
    thumbnail: media.image_versions2?.candidates?.[0]?.url || media.display_uri || null,
    duration: media.video_duration || null,
  };
}

export function instagramFromHtml(html) {
  let media;
  for (const m of html.matchAll(/<script\b[^>]*\bdata-sjs>(\{.+?\})<\/script>/g)) {
    if (!m[1].includes("xig_polaris_media")) continue;
    try {
      media = findKey(JSON.parse(m[1]), "xig_polaris_media");
    } catch {
      continue;
    }
    if (media) break;
  }
  const post = media?.if_not_gated_logged_out;
  if (!post) {
    throw new ExtractError("Instagram didn't show this post without a login. It may be private or age-restricted, "
      + "or Instagram is limiting visitors right now. Try again later.", 403);
  }
  const videos = [];
  if (Array.isArray(post.carousel_media)) {
    for (const child of post.carousel_media) {
      const v = igVideo(child, post);
      if (v) videos.push(v);
    }
  } else {
    const v = igVideo(post, post);
    if (v) videos.push(v);
  }
  if (!videos.length) throw new ExtractError("That Instagram post is a photo, not a video.");

  const user = post.user || {};
  return {
    platform: "instagram",
    id: post.code || null,
    title: firstLine(post.caption?.text) || `Instagram video by @${user.username || "unknown"}`,
    author: user.username ? `@${user.username}` : null,
    authorName: user.full_name || null,
    thumbnail: videos[0].thumbnail || post.display_uri || null,
    duration: videos[0].duration,
    date: post.taken_at ? Number(post.taken_at) * 1000 : null,
    videos,
  };
}

// ---------------------------------------------------------------- Facebook

const decodeEntities = (s) => String(s || "")
  .replace(/&#x([\da-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function jsonString(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return null;
  }
}

function meta(html, prop) {
  const m = html.match(new RegExp(`<meta[^>]+property="${prop}"[^>]+content="([^"]*)"`)) || html.match(new RegExp(`<meta[^>]+content="([^"]*)"[^>]+property="${prop}"`));
  return m ? decodeEntities(m[1]) : null;
}

/** id: the video id from the link, when known, to pick the right video on pages that show several. */
export function facebookFromHtml(html, id = null) {
  // Every video on the page has its own block; take the one for this id, else the first.
  let at = id ? html.indexOf(`"video_id":"${id}"`) : -1;
  if (at < 0 && id) at = html.indexOf(`"id":"${id}"`);
  const urlAfter = (key) => {
    const re = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)+)"`, "g");
    let best = null;
    for (const m of html.matchAll(re)) {
      if (!best || (at >= 0 && Math.abs(m.index - at) < Math.abs(best.index - at))) best = m;
    }
    return best ? jsonString(best[1]) : null;
  };
  const hd = urlAfter("browser_native_hd_url");
  const sd = urlAfter("browser_native_sd_url") || urlAfter("playable_url");
  if (!hd && !sd) {
    throw new ExtractError("Facebook didn't show this video without a login. Only public reels and videos work here; "
      + "for private ones or whole pages, use the Vidstash desktop app.", 403);
  }
  const ogTitle = meta(html, "og:title") || "";
  // "9.9K views · 339 reactions | Caption | Page name"
  const parts = ogTitle.split(" | ").map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1 && /views|reactions|Aufrufe|vues/i.test(parts[0])) parts.shift();
  const caption = meta(html, "og:description") || parts[0] || "";
  const author = parts.length > 1 ? parts[parts.length - 1] : null;
  const dur = html.match(/"playable_duration_in_ms":(\d+)/);
  const time = html.match(/"publish_time":(\d{9,})/) || html.match(/"creation_time":(\d{9,})/);
  const thumb = html.match(/"preferred_thumbnail":\{"image":\{"uri":"((?:[^"\\]|\\.)+)"/);
  const videos = [];
  if (hd) videos.push({ url: hd, quality: "HD" });
  if (sd && sd !== hd) videos.push({ url: sd, quality: "SD" });
  return {
    platform: "facebook",
    id,
    title: firstLine(caption) || "Facebook video",
    author: null,
    authorName: author && author.length < 80 ? author : null,
    thumbnail: (thumb && jsonString(thumb[1])) || meta(html, "og:image"),
    duration: dur ? Math.round(Number(dur[1]) / 1000) : null,
    date: time ? Number(time[1]) * 1000 : null,
    // Facebook mutes some videos (usually music rights); the file then has no sound track at all.
    muted: /"audio_availability":"(?:AVAILABLE_BUT_MUTED|UNAVAILABLE)"/.test(html),
    videos,
  };
}
