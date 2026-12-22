// Visit statistics for the admin (admin.hossameldin.dev → Statistics → Vidstash), written to the
// portfolio's D1 database (binding DB): page views in vidstash_views and what visitors did in
// vidstash_events. The same rules as the portfolio's counting (hossameldin.dev apps/site/src/lib/visit.ts):
// no cookies and no stored IP address (a visitor is a hash of IP + browser + the day + a secret, so it
// changes daily); bots, requests that aren't a page being opened, cloud and scanner networks, and
// crawlers opening the page faster than anyone reads aren't counted. Never anything about the videos.

const BOTS = /bot|crawl|spider|slurp|preview|facebookexternalhit|embed|monitor|uptime|lighthouse|headless|pagespeed|curl|wget|python|httpclient|go-http|axios|node-fetch|postman/i;
const APPS = /whatsapp|telegram|discord|slack/i;
const BROWSER = /^Mozilla\/5\.0 \(/;

/** Link-preview fetchers and scripts; people reading inside messaging apps use a real browser and count. */
export function isBot(userAgent) {
  if (!userAgent || BOTS.test(userAgent)) return true;
  return APPS.test(userAgent) && !BROWSER.test(userAgent);
}

/**
 * A person opening the page: `Sec-Fetch-Dest: document` + `Sec-Fetch-Mode: navigate`, or, from browsers too
 * old for those headers, real languages (`Accept-Language: *` is Node's fetch, which scrapers use).
 */
export function isPageLoad(headers) {
  const dest = headers.get("sec-fetch-dest");
  const mode = headers.get("sec-fetch-mode");
  if (dest || mode) return dest === "document" && mode === "navigate";
  const languages = headers.get("accept-language")?.trim();
  return !!languages && languages !== "*";
}

/**
 * Cloud, hosting and scanner networks (Cloudflare's asOrganization). Akamai Technologies, Cloudflare and
 * Fastly stay counted: they carry iCloud Private Relay and WARP.
 */
const CLOUD = /amazon|\baws\b|google(?! fiber)|microsoft|azure|digitalocean|hetzner|\bovh|linode|akamai connected cloud|vultr|choopa|constant company|alibaba|aliyun|tencent|huawei|oracle|contabo|scaleway|online s\.?a\.?s|leaseweb|m247|datacamp|hostinger|ionos|kamatera|zenlayer|ucloud|bytedance|byteplus|g-?core|servers\.com|psychz|colocrossing|netcup|censys|shodan|driftnet|internet measurement|palo alto networks/i;
export function isCloudNetwork(asOrganization) {
  return typeof asOrganization === "string" && CLOUD.test(asOrganization);
}

/** Cloudflare's country code, without its "unknown" (XX) and Tor (T1) values. */
export function countryCode(value) {
  return typeof value === "string" && /^[A-Z]{2}$/.test(value) && value !== "XX" && value !== "T1" ? value : null;
}

const REF_TAGS = {
  linkedin: "linkedin.com", github: "github.com", x: "x.com", twitter: "x.com", google: "google.com",
  ask: "ask.hossameldin.dev", portfolio: "hossameldin.dev", vidstash: "vidstash.hossameldin.dev",
};

/** Where a visit came from: a link's `?ref=` tag, else the linking page's host; never Vidstash itself. */
export function sourceOf(referer, url) {
  const own = url.hostname.replace(/^www\./, "");
  const raw = (url.searchParams.get("ref") ?? url.searchParams.get("utm_source") ?? "").trim().toLowerCase().replace(/^www\./, "");
  let source = /^[a-z0-9][a-z0-9.-]{0,39}$/.test(raw) ? (REF_TAGS[raw] ?? raw) : null;
  if (!source) {
    try {
      source = new URL(referer ?? "").hostname.toLowerCase().replace(/^www\./, "") || null;
    } catch {
      source = null;
    }
  }
  return source && source !== own ? source : null;
}

/** The browser's first language as two letters ("pt-BR,pt;q=0.9" → "pt"), or "unknown". */
export function browserLang(acceptLanguage) {
  const first = (acceptLanguage ?? "").split(",")[0].trim().toLowerCase().slice(0, 2);
  return /^[a-z]{2}$/.test(first) ? first : "unknown";
}

export const deviceOf = (ua) => (/Mobi|Android|iPhone|iPad/i.test(ua ?? "") ? "mobile" : "desktop");

/** What the page may report (anything else is refused). */
const STEPS = ["find", "save"];
const PLATFORMS = ["kick", "tiktok", "facebook", "instagram", "unknown"];
const OUTCOMES = ["ok", "failed", "cancelled"];
export const REASONS = ["bad-link", "not-found", "private", "not-video", "busy", "site", "network", "too-big", "desktop-only", "other"];

/** A reported event, checked against the lists above; null when anything is off. */
export function readEvent(body) {
  if (!body || typeof body !== "object") return null;
  const { step, platform, outcome, reason } = body;
  if (!STEPS.includes(step) || !PLATFORMS.includes(platform) || !OUTCOMES.includes(outcome)) return null;
  if (outcome === "failed") return { step, platform, outcome, reason: REASONS.includes(reason) ? reason : "other" };
  return { step, platform, outcome, reason: null };
}

/** A visitor who opens the page this many times within this many seconds is a crawler. */
export const BURST = { views: 6, seconds: 30 };
const CRAWLER_MEMORY = 60 * 60;
const CRAWLER_CLEANUP = 10 * 60;

async function sha256(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function visitorOf(request, env, day) {
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  const ua = request.headers.get("user-agent") ?? "";
  return (await sha256(`${day}|${ip}|${ua}|${env.VISIT_SALT ?? ""}`)).slice(0, 20);
}

function crawlerMemory(url, visitor) {
  const cache = typeof caches === "undefined" ? null : caches.default;
  const key = new Request(`${url.origin}/__crawler/${visitor}`);
  return {
    has: async () => !!(await cache?.match(key)),
    add: async () => cache?.put(key, new Response("1", { headers: { "cache-control": `max-age=${CRAWLER_MEMORY}` } })),
  };
}

/** Counts one opening of the page (run after the response is sent, with waitUntil). */
export async function recordView(request, env) {
  if (!env.DB || request.method !== "GET") return;
  const ua = request.headers.get("user-agent") ?? "";
  if (isBot(ua) || request.headers.get("purpose") === "prefetch" || request.headers.get("sec-purpose")?.includes("prefetch")) return;
  if (!isPageLoad(request.headers) || isCloudNetwork(request.cf?.asOrganization)) return;

  const url = new URL(request.url);
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const visitor = await visitorOf(request, env, day);
  const memory = crawlerMemory(url, visitor);
  if (await memory.has()) return;
  const since = (seconds) => new Date(now - seconds * 1000).toISOString();
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM vidstash_views WHERE day = ? AND visitor = ? AND at > ?")
    .bind(day, visitor, since(BURST.seconds)).first();
  if ((recent?.n ?? 0) >= BURST.views - 1) {
    await memory.add();
    await env.DB.prepare("DELETE FROM vidstash_views WHERE day = ? AND visitor = ? AND at > ?").bind(day, visitor, since(CRAWLER_CLEANUP)).run();
    return;
  }
  await env.DB.prepare("INSERT INTO vidstash_views (day, path, lang, referrer, country, device, visitor) VALUES (?, '/', ?, ?, ?, ?, ?)")
    .bind(day, browserLang(request.headers.get("accept-language")), sourceOf(request.headers.get("referer"), url),
      countryCode(request.cf?.country), deviceOf(ua), visitor).run();
}

/**
 * Stores one event the page reported (POST /api/event, a small JSON body). Only from this site's own page
 * (Sec-Fetch-Site: same-origin, or the Origin header), never from bots or cloud networks. Returns the HTTP status.
 */
export async function recordEvent(request, env) {
  if (!env.DB) return 204;
  const url = new URL(request.url);
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  if (site ? site !== "same-origin" : origin !== url.origin) return 403;
  const ua = request.headers.get("user-agent") ?? "";
  if (isBot(ua) || isCloudNetwork(request.cf?.asOrganization)) return 204;
  const text = await request.text();
  if (text.length > 300) return 413;
  let event;
  try {
    event = readEvent(JSON.parse(text));
  } catch {
    event = null;
  }
  if (!event) return 400;
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare("INSERT INTO vidstash_events (day, visitor, step, platform, outcome, reason, country, device) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(day, await visitorOf(request, env, day), event.step, event.platform, event.outcome, event.reason, countryCode(request.cf?.country), deviceOf(ua)).run();
  return 204;
}
