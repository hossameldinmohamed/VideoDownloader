import { test } from "node:test";
import assert from "node:assert/strict";
import { browserLang, countryCode, deviceOf, isBot, isCloudNetwork, isPageLoad, readEvent, sourceOf } from "../src/visits.js";
import { reasonOf } from "../public/lib/usage.js";

const h = (values) => ({ get: (n) => values[n] ?? null });

test("only people opening the page count", () => {
  assert.equal(isPageLoad(h({ "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" })), true);
  assert.equal(isPageLoad(h({ "accept-language": "pt-BR,pt;q=0.9" })), true);
  assert.equal(isPageLoad(h({})), false);
  assert.equal(isPageLoad(h({ "sec-fetch-mode": "cors", "accept-language": "*" })), false);
  assert.equal(isBot("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15"), false);
  for (const ua of ["curl/8", "Googlebot/2.1", "WhatsApp/2.23", "", null]) assert.equal(isBot(ua), true, String(ua));
  assert.equal(isCloudNetwork("Amazon.com, Inc."), true);
  assert.equal(isCloudNetwork("Akamai Technologies, Inc."), false);
  assert.equal(countryCode("BR"), "BR");
  assert.equal(countryCode("T1"), null);
});

test("source, language and device", () => {
  const u = (s) => new URL(s);
  assert.equal(sourceOf(null, u("https://vidstash.hossameldin.dev/?ref=portfolio")), "hossameldin.dev");
  assert.equal(sourceOf("https://www.reddit.com/r/x", u("https://vidstash.hossameldin.dev/")), "reddit.com");
  assert.equal(sourceOf("https://vidstash.hossameldin.dev/?url=x", u("https://vidstash.hossameldin.dev/")), null);
  assert.equal(sourceOf(null, u("https://vidstash.hossameldin.dev/?ref=%3Cx%3E")), null);
  assert.equal(browserLang("pt-BR,pt;q=0.9,en;q=0.8"), "pt");
  assert.equal(browserLang("*"), "unknown");
  assert.equal(browserLang(null), "unknown");
  assert.equal(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"), "mobile");
  assert.equal(deviceOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "desktop");
});

test("the page may report only known steps, sites, outcomes and reasons", () => {
  assert.deepEqual(readEvent({ step: "save", platform: "kick", outcome: "ok" }), { step: "save", platform: "kick", outcome: "ok", reason: null });
  assert.deepEqual(readEvent({ step: "find", platform: "tiktok", outcome: "failed", reason: "not-found" }), { step: "find", platform: "tiktok", outcome: "failed", reason: "not-found" });
  assert.equal(readEvent({ step: "find", platform: "tiktok", outcome: "failed", reason: "https://secret" }).reason, "other");
  assert.equal(readEvent({ step: "save", platform: "kick", outcome: "ok", reason: "x" }).reason, null);
  for (const bad of [null, "x", {}, { step: "delete", platform: "kick", outcome: "ok" }, { step: "find", platform: "youtube", outcome: "ok" }, { step: "find", platform: "kick", outcome: "maybe" }]) {
    assert.equal(readEvent(bad), null, JSON.stringify(bad));
  }
});

test("failures become a few reason codes, from Vidstash's own messages", () => {
  class LinkError extends Error {}
  class KickError extends Error {}
  const cases = [
    [new LinkError("That doesn't look like a link."), "bad-link"],
    [new LinkError("Paste a Kick, TikTok or Facebook link."), "bad-link"],
    [new Error("That link leads somewhere other than TikTok, Instagram or Facebook."), "bad-link"],
    [new Error("That link doesn't lead to a TikTok video."), "bad-link"],
    [new KickError("Couldn't find that clip. It may have been deleted."), "not-found"],
    [new KickError("Couldn't find that Kick channel. Check the link or name."), "not-found"],
    [Object.assign(new Error("That post doesn't exist any more."), { status: 404 }), "not-found"],
    [new Error("Instagram didn't show this post without a login. It may be private or age-restricted, …"), "private"],
    [new Error("Facebook didn't show this video without a login. Only public reels and videos work here; …"), "private"],
    [new Error("That TikTok post is a photo slideshow, not a video."), "not-video"],
    [new Error("That Instagram post is a photo, not a video."), "not-video"],
    [Object.assign(new Error("The site is limiting visitors right now. Try again in a few minutes."), { status: 429 }), "busy"],
    [Object.assign(new Error("Too many requests. Wait a minute and try again."), { status: 429 }), "busy"],
    [new Error("Too big for this browser to hold in memory. Choose a folder in Options …"), "too-big"],
    [new KickError("Couldn't reach Kick. Check your connection, or turn off a blocker for kick.com."), "network"],
    [new TypeError("Failed to fetch"), "network"],
    [new KickError("Kick answered with an error (503). Try again in a minute."), "site"],
    [Object.assign(new Error("TikTok refused the video file (403). Try again in a minute."), { status: 502 }), "site"],
    [new Error("The relay didn't answer. Try again in a minute."), "site"],
    [new Error("Instagram blocks downloads from web servers, so Instagram reels need the free Vidstash desktop app, …"), "desktop-only"],
    [new Error("Something odd"), "other"],
  ];
  for (const [error, code] of cases) assert.equal(reasonOf(error), code, error.message);
});
