// What did the user paste? Shared by the page and the Worker.

const KICK_RESERVED = new Set(["video", "videos", "categories", "category", "search", "auth", "browse", "following",
  "dashboard", "clips", "terms-of-service", "privacy-policy", "community-guidelines"]);
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export class LinkError extends Error {}

export function toUrl(text) {
  const t = String(text || "").trim().replace(/^<|>$/g, "");
  if (!t) throw new LinkError("Paste a Kick, TikTok or Facebook link.");
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    throw new LinkError("That doesn't look like a link.");
  }
  if (!/\./.test(url.hostname)) throw new LinkError("That doesn't look like a link.");
  return url;
}

function host(url) {
  return url.hostname.toLowerCase().replace(/^(www|m)\./, "");
}

/**
 * Returns one of
 *   { platform: "kick", kind: "channel", slug, tab }
 *   { platform: "kick", kind: "vod", slug, id }
 *   { platform: "kick", kind: "clip", slug, id }
 *   { platform: "tiktok", kind: "video", url }
 *   { platform: "instagram", kind: "video", url }
 *   { platform: "facebook", kind: "video", url }
 * A plain name (no link) is a Kick channel, unless TikTok or Facebook was picked.
 */
const BARE_NAME = /^@?[\w.-]{2,60}$/;

export function parseLink(text, platform = "auto") {
  const bare = String(text || "").trim();
  if (BARE_NAME.test(bare) && !/\.(com|be|watch|am)$/i.test(bare)) {
    const name = bare.replace(/^@/, "");
    // On the web only Kick has whole channels, so a plain name means a Kick channel.
    if ((platform === "auto" || platform === "kick") && /^[\w-]+$/.test(name)) {
      return { platform: "kick", kind: "channel", slug: name.toLowerCase(), tab: "videos" };
    }
    if (platform === "auto" || platform === "kick") throw new LinkError("Kick channel names only have letters, numbers, - and _.");
    throw new LinkError(`Paste the link of one ${{ tiktok: "TikTok video", instagram: "Instagram reel or post", facebook: "Facebook reel or video" }[platform] || "video"} (Share → Copy link).`);
  }
  const url = toUrl(text);
  const h = host(url);
  const parts = url.pathname.split("/").filter(Boolean);

  if (h === "kick.com") {
    const clip = url.searchParams.get("clip");
    const slug = (parts[0] || "").toLowerCase();
    if (clip && /^clip_\w+$/.test(clip) && slug) return { platform: "kick", kind: "clip", slug, id: clip };
    if (!slug || KICK_RESERVED.has(slug) || !/^[\w-]+$/.test(slug)) {
      throw new LinkError("That Kick link isn't a channel, past broadcast or clip.");
    }
    if (parts[1] === "videos" && parts[2]) {
      if (!UUID.test(parts[2])) throw new LinkError("That Kick broadcast link looks cut off. Copy it again.");
      return { platform: "kick", kind: "vod", slug, id: parts[2].toLowerCase() };
    }
    if (parts[1] === "clips" && parts[2]) {
      if (!/^clip_\w+$/.test(parts[2])) throw new LinkError("That Kick clip link looks cut off. Copy it again.");
      return { platform: "kick", kind: "clip", slug, id: parts[2] };
    }
    return { platform: "kick", kind: "channel", slug, tab: parts[1] === "clips" ? "clips" : "videos" };
  }

  if (h === "tiktok.com" || h === "vm.tiktok.com" || h === "vt.tiktok.com") {
    if (h !== "tiktok.com" || parts[0] === "t") {
      if (!parts.length || (parts[0] === "t" && !parts[1])) throw new LinkError("That TikTok link looks cut off.");
      return { platform: "tiktok", kind: "video", url: `https://${url.hostname.toLowerCase()}${url.pathname}` };
    }
    if (parts[0]?.startsWith("@") && parts[1] === "photo") {
      throw new LinkError("That TikTok post is a photo slideshow, not a video.");
    }
    let id = null;
    if (parts[0]?.startsWith("@") && parts[1] === "video") id = parts[2];
    else if (parts[0] === "embed") id = parts[1] === "v2" ? parts[2] : parts[1];
    else if (parts[0] === "share" && parts[1] === "video") id = parts[2];
    else if (parts[0] === "v") id = (parts[1] || "").replace(/\.html$/, "");
    if (id && /^\d{8,25}$/.test(id)) {
      const user = parts[0]?.startsWith("@") ? parts[0] : "@";
      return { platform: "tiktok", kind: "video", id, url: `https://www.tiktok.com/${user}/video/${id}` };
    }
    if (parts[0]?.startsWith("@") && parts.length === 1) {
      throw new LinkError("Paste the link of one TikTok video (Share → Copy link), not a whole profile.");
    }
    throw new LinkError("That TikTok link isn't a video.");
  }

  if (h === "instagram.com" || h === "instagr.am") {
    if (parts[0] === "share" && parts.length >= 2) {
      return { platform: "instagram", kind: "video", url: `https://www.instagram.com/${parts.join("/")}/` };
    }
    const i = parts.findIndex((p) => ["p", "reel", "reels", "tv"].includes(p));
    if (i >= 0 && i <= 1 && parts[i + 1] && /^[\w-]{5,}$/.test(parts[i + 1])) {
      const code = parts[i + 1];
      return { platform: "instagram", kind: "video", code, url: `https://www.instagram.com/p/${code}/` };
    }
    if (parts[0] === "stories") throw new LinkError("Instagram stories need a login, so they can't be saved here.");
    throw new LinkError("Paste the link of one Instagram reel or post (Share → Copy link). Profiles need a login.");
  }

  if (h === "facebook.com" || h === "web.facebook.com" || h === "fb.com" || h === "fb.watch") {
    const canonical = (path) => ({ platform: "facebook", kind: "video", url: `https://www.facebook.com${path}` });
    if (h === "fb.watch") {
      if (!parts[0]) throw new LinkError("That fb.watch link looks cut off.");
      return { platform: "facebook", kind: "video", url: `https://fb.watch/${parts[0]}/` };
    }
    if (parts[0] === "share" && ["r", "v"].includes(parts[1]) && parts[2]) return canonical(`/share/${parts[1]}/${parts[2]}/`);
    if (parts[0] === "reel" && /^\d+$/.test(parts[1] || "")) return { ...canonical(`/reel/${parts[1]}/`), id: parts[1] };
    const v = url.searchParams.get("v");
    if ((parts[0] === "watch" || parts[0] === "video.php") && /^\d+$/.test(v || "")) return { ...canonical(`/watch/?v=${v}`), id: v };
    const vi = parts.indexOf("videos");
    const id = vi >= 0 ? parts.slice(vi + 1).reverse().find((p) => /^\d{6,}$/.test(p)) : null;
    if (id) return { ...canonical(`/${parts.slice(0, vi + 1).join("/")}/${id}/`), id };
    throw new LinkError("Paste the link of one Facebook reel or video. Whole pages need the Vidstash desktop app, because Facebook only lists them to logged-in people.");
  }
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(h)) {
    throw new LinkError("YouTube needs the Vidstash desktop app (see below): YouTube blocks downloads from web servers.");
  }
  throw new LinkError("Only Kick, TikTok and Facebook links work here.");
}

/** Kick's new video ids are UUIDv7: the first 48 bits are the creation time in ms. */
export function uuidv7Time(id) {
  const hex = id.replace(/-/g, "");
  if (hex[12] !== "7") return null;
  return parseInt(hex.slice(0, 12), 16);
}

export function safeFileName(name, ext = "mp4") {
  const base = String(name || "video").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/\s+/g, " ")
    .trim().slice(0, 150).replace(/[ .]+$/, "") || "video";
  return `${base}.${ext}`;
}
