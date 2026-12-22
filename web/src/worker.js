// Vidstash on the web: serves the page (public/) and two small endpoints for
// the sites a browser can't read on its own.
//
//   GET /api/info?url=<TikTok, Instagram or Facebook link> → title, thumbnail, files
//   GET /api/file?...                              → the video, passed through
//   POST /api/event                                → what a visitor did, for the admin's statistics
//
// Kick never comes here: the page talks to Kick directly. Nothing about the videos is stored:
// each request fetches from the site and streams the answer back. Openings of the page and the
// page's events (found, saved, failed and why) are counted for the admin's statistics (src/visits.js).
import { LinkError, parseLink, safeFileName } from "../public/lib/links.js";
import { ExtractError, facebookFromHtml, instagramFromHtml, tiktokFromHtml } from "./extract.js";
import { recordEvent, recordView } from "./visits.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";
const PAGE_HEADERS = {
  "User-Agent": UA,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Mode": "navigate",
};
const PAGE_HOSTS = /^(?:[\w-]+\.)*(?:tiktok\.com|instagram\.com|facebook\.com)$|^fb\.watch$/;
// Instagram and Facebook serve their files from Meta's CDN.
const META_CDN = /^(?:[\w-]+\.)*(?:cdninstagram\.com|fbcdn\.net)$/;

// Instagram refuses requests from Cloudflare's servers (HTTP 429 on almost every lookup), so the
// website sends Instagram links to the desktop app. The code stays here, ready to switch back on.
const INSTAGRAM_ON = false;
const INSTAGRAM_OFF = "Instagram blocks downloads from web servers, so Instagram reels need the free Vidstash desktop app, which runs on your own computer.";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});

function attachment(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Fetch a TikTok/Instagram page, following redirects only within those sites. */
async function fetchPage(url) {
  const cookies = new Map();
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    const u = new URL(current);
    if (u.protocol !== "https:" || !PAGE_HOSTS.test(u.hostname)) {
      throw new ExtractError("That link leads somewhere other than TikTok, Instagram or Facebook.");
    }
    const headers = { ...PAGE_HEADERS };
    if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const r = await fetch(current, { headers, redirect: "manual" });
    for (const c of r.headers.getSetCookie?.() || []) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (i > 0) cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
    const location = r.headers.get("Location");
    if (r.status >= 300 && r.status < 400 && location) {
      await r.body?.cancel();
      current = new URL(location, current).href;
      continue;
    }
    if (r.status === 404) throw new ExtractError("That post doesn't exist any more.", 404);
    if (r.status === 429) throw new ExtractError("The site is limiting visitors right now. Try again in a few minutes.", 429);
    if (!r.ok) throw new ExtractError(`The site answered with an error (${r.status}). Try again in a minute.`, 502);
    return { html: await r.text(), url: current, cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") };
  }
  throw new ExtractError("That link redirects too many times.");
}

function redirectedAway(link, finalUrl) {
  const path = new URL(finalUrl).pathname;
  if (link.platform === "tiktok") return !/\/video\/\d+/.test(path);
  return /\/accounts\/login|^\/login/.test(path);
}

const LOGIN_MESSAGE = {
  tiktok: "That TikTok link doesn't lead to a video. Copy it again from the app (Share → Copy link).",
  instagram: "Instagram asked for a login. The post may be private, or Instagram is limiting visitors. Try again later.",
  facebook: "Facebook asked for a login, so this video isn't public. Private videos and whole pages need the Vidstash desktop app.",
};

function readPage(link, page) {
  if (link.platform === "tiktok") return tiktokFromHtml(page.html);
  if (link.platform === "instagram") return instagramFromHtml(page.html);
  const id = link.id || new URL(page.url).pathname.match(/\/(?:reel|videos)\/(?:[^/]+\/)?(\d{6,})/)?.[1]
    || new URL(page.url).searchParams.get("v");
  return facebookFromHtml(page.html, id);
}

async function lookup(link) {
  try {
    return await lookupOnce(link);
  } catch (e) {
    // Instagram and Facebook now and then send the logged-out page without the post; a fresh request usually gets it.
    if (link.platform === "tiktok" || !(e instanceof ExtractError) || e.status !== 403) throw e;
    await new Promise((ok) => setTimeout(ok, 500));
    return lookupOnce(link);
  }
}

async function lookupOnce(link) {
  const page = await fetchPage(link.url);
  if (redirectedAway(link, page.url)) throw new ExtractError(LOGIN_MESSAGE[link.platform]);
  return { info: readPage(link, page), page };
}

function fileName(info, suffix = "") {
  return safeFileName(`${info.author ? `${info.author} - ` : ""}${info.title}${suffix}`);
}

async function handleInfo(url) {
  const link = parseLink(url.searchParams.get("url"));
  if (link.platform === "kick") throw new ExtractError("Kick links are handled in the page.", 400);
  if (link.platform === "instagram" && !INSTAGRAM_ON) throw new ExtractError(INSTAGRAM_OFF, 400);
  const { info, page } = await lookup(link);
  const files = [];
  if (info.platform === "tiktok") {
    for (const f of info.formats) {
      const q = new URLSearchParams({ url: page.url, f: f.id, name: fileName(info) });
      files.push({ label: `${f.height ? `${Math.min(f.width || f.height, f.height)}p` : "Original"} · ${f.codec === "h264" ? "MP4 (plays everywhere)" : "HEVC (smaller)"}`,
        width: f.width, height: f.height, size: f.size, codec: f.codec, href: `/api/file?${q}` });
    }
  } else if (info.platform === "facebook") {
    for (const v of info.videos) {
      const q = new URLSearchParams({ src: v.url, name: fileName(info, v.quality === "SD" && info.videos.length > 1 ? " (SD)" : "") });
      files.push({ label: v.quality === "HD" ? "HD MP4" : "SD MP4 (smaller)", quality: v.quality, size: null, codec: "h264", href: `/api/file?${q}` });
    }
  } else {
    info.videos.forEach((v, i) => {
      const suffix = info.videos.length > 1 ? ` (${i + 1})` : "";
      const q = new URLSearchParams({ src: v.url, name: fileName(info, suffix) });
      files.push({ label: `${info.videos.length > 1 ? `Video ${i + 1} · ` : ""}${v.height ? `${Math.min(v.width || v.height, v.height)}p` : "Original"} MP4`,
        width: v.width, height: v.height, size: null, codec: "h264", href: `/api/file?${q}` });
    });
  }
  const { formats, videos, ...rest } = info;
  return json({ ...rest, files });
}

async function pass(upstream, name) {
  if (!upstream.ok || !upstream.body) {
    await upstream.body?.cancel();
    throw new ExtractError("The video server refused the file. Paste the link again for a fresh one.", 502);
  }
  const headers = new Headers({
    "Content-Type": "video/mp4",
    "Content-Disposition": attachment(name),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const length = upstream.headers.get("Content-Length");
  if (length && upstream.status === 200) headers.set("Content-Length", length);
  return new Response(upstream.body, { status: 200, headers });
}

async function handleFile(url) {
  const name = safeFileName((url.searchParams.get("name") || "video").replace(/\.mp4$/i, ""));
  const src = url.searchParams.get("src");
  if (src) {
    const u = new URL(src);
    if (u.protocol !== "https:" || !META_CDN.test(u.hostname)) throw new ExtractError("Not an Instagram or Facebook video file.", 400);
    const referer = /fbcdn\.net$/.test(u.hostname) && !/cdninstagram/.test(u.hostname) ? "https://www.facebook.com/" : "https://www.instagram.com/";
    return pass(await fetch(u, { headers: { "User-Agent": UA, Referer: referer } }), name);
  }
  // TikTok's files only open with the cookies its page sets, so fetch a fresh page each time.
  const link = parseLink(url.searchParams.get("url"));
  if (link.platform !== "tiktok") throw new ExtractError("Not a TikTok link.", 400);
  const { info, page } = await lookup(link);
  const format = info.formats.find((f) => f.id === url.searchParams.get("f")) || info.formats[0];
  let last;
  for (const fileUrl of format.urls) {
    const u = new URL(fileUrl);
    if (u.protocol !== "https:" || !/(?:^|\.)(?:tiktok\.com|tiktokcdn(?:-[a-z]+)?\.com|tiktokv\.com|byteoversea\.com|ibytedtos\.com)$/.test(u.hostname)) continue;
    last = await fetch(u, { headers: { "User-Agent": UA, Referer: "https://www.tiktok.com/", Cookie: page.cookie } });
    if (last.ok) return pass(last, name);
    await last.body?.cancel();
  }
  throw new ExtractError(`TikTok refused the video file${last ? ` (${last.status})` : ""}. Try again in a minute.`, 502);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      // Only "/" comes here (wrangler.jsonc run_worker_first); it's counted after the page is sent.
      if (url.pathname === "/") ctx?.waitUntil(recordView(request, env).catch((e) => console.error("View not counted:", e)));
      return env.ASSETS.fetch(request);
    }
    if (url.pathname === "/api/event") {
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
      if (env.LIMITER) {
        const { success } = await env.LIMITER.limit({ key: `event:${request.headers.get("CF-Connecting-IP") || "local"}` });
        if (!success) return new Response(null, { status: 429 });
      }
      const status = await recordEvent(request, env).catch((e) => {
        console.error("Event not counted:", e);
        return 204;
      });
      return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
    }
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

    if (env.LIMITER) {
      const key = request.headers.get("CF-Connecting-IP") || "local";
      const { success } = await env.LIMITER.limit({ key });
      if (!success) return json({ error: "Too many requests. Wait a minute and try again." }, 429);
    }
    try {
      if (url.pathname === "/api/info") return await handleInfo(url);
      if (url.pathname === "/api/file") return await handleFile(url);
      return json({ error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof LinkError) return json({ error: e.message }, 400);
      if (e instanceof ExtractError) return json({ error: e.message }, e.status);
      if (e instanceof TypeError && /URL/i.test(e.message)) return json({ error: "That isn't a valid link." }, 400);
      console.error(e);
      return json({ error: "Something went wrong reaching the site. Try again in a minute." }, 502);
    }
  },
};
