import test from "node:test";
import assert from "node:assert/strict";
import { LinkError, parseLink, safeFileName, uuidv7Time } from "../public/lib/links.js";

const ok = [
  ["https://kick.com/xqc", { platform: "kick", kind: "channel", slug: "xqc", tab: "videos" }],
  ["kick.com/XQC/clips", { platform: "kick", kind: "channel", slug: "xqc", tab: "clips" }],
  ["https://www.kick.com/xqc/about", { platform: "kick", kind: "channel", slug: "xqc", tab: "videos" }],
  ["https://kick.com/xqc/videos/01A22426-B818-7572-AD81-FC83183561E9", { platform: "kick", kind: "vod", slug: "xqc", id: "01a22426-b818-7572-ad81-fc83183561e9" }],
  ["https://kick.com/xqc/clips/clip_01M84F46MH6BHK50AC66B76Q8X", { platform: "kick", kind: "clip", slug: "xqc", id: "clip_01M84F46MH6BHK50AC66B76Q8X" }],
  ["https://kick.com/xqc?clip=clip_01M84F46MH6BHK50AC66B76Q8X", { platform: "kick", kind: "clip", slug: "xqc", id: "clip_01M84F46MH6BHK50AC66B76Q8X" }],
  ["https://www.tiktok.com/@khaby.lame/video/7697307919943060767?is_from_webapp=1", { platform: "tiktok", kind: "video", id: "7697307919943060767", url: "https://www.tiktok.com/@khaby.lame/video/7697307919943060767" }],
  ["https://www.tiktok.com/embed/v2/7697307919943060767", { platform: "tiktok", kind: "video", id: "7697307919943060767", url: "https://www.tiktok.com/@/video/7697307919943060767" }],
  ["https://m.tiktok.com/v/7697307919943060767.html", { platform: "tiktok", kind: "video", id: "7697307919943060767", url: "https://www.tiktok.com/@/video/7697307919943060767" }],
  ["https://vm.tiktok.com/ZMabc123/", { platform: "tiktok", kind: "video", url: "https://vm.tiktok.com/ZMabc123/" }],
  ["https://www.tiktok.com/t/ZTabc123/", { platform: "tiktok", kind: "video", url: "https://www.tiktok.com/t/ZTabc123/" }],
  ["https://www.instagram.com/reel/Cop84x6u7CP/?igsh=abc", { platform: "instagram", kind: "video", code: "Cop84x6u7CP", url: "https://www.instagram.com/p/Cop84x6u7CP/" }],
  ["instagram.com/reels/Cop84x6u7CP", { platform: "instagram", kind: "video", code: "Cop84x6u7CP", url: "https://www.instagram.com/p/Cop84x6u7CP/" }],
  ["https://www.instagram.com/natgeo/p/BQ0eAlwhDrw/", { platform: "instagram", kind: "video", code: "BQ0eAlwhDrw", url: "https://www.instagram.com/p/BQ0eAlwhDrw/" }],
  ["https://www.instagram.com/share/reel/BAJxYz12_ab/", { platform: "instagram", kind: "video", url: "https://www.instagram.com/share/reel/BAJxYz12_ab/" }],
  ["https://www.facebook.com/reel/1195289147628387?mibextid=x", { platform: "facebook", kind: "video", id: "1195289147628387", url: "https://www.facebook.com/reel/1195289147628387/" }],
  ["https://m.facebook.com/watch/?v=647537299265662", { platform: "facebook", kind: "video", id: "647537299265662", url: "https://www.facebook.com/watch/?v=647537299265662" }],
  ["https://www.facebook.com/infopico/videos/some-title/647537299265662/", { platform: "facebook", kind: "video", id: "647537299265662", url: "https://www.facebook.com/infopico/videos/647537299265662/" }],
  ["https://fb.watch/abcDEF12/", { platform: "facebook", kind: "video", url: "https://fb.watch/abcDEF12/" }],
  ["https://www.facebook.com/share/r/1AbCdEf/", { platform: "facebook", kind: "video", url: "https://www.facebook.com/share/r/1AbCdEf/" }],
];

test("a plain name opens a Kick channel", () => {
  assert.deepEqual(parseLink("@XQC", "kick"), { platform: "kick", kind: "channel", slug: "xqc", tab: "videos" });
  assert.deepEqual(parseLink("xqc"), { platform: "kick", kind: "channel", slug: "xqc", tab: "videos" });
  assert.throws(() => parseLink("some.one"), /letters, numbers/);
  assert.throws(() => parseLink("someone", "tiktok"), /one TikTok video/);
});
for (const [input, want] of ok) test(`parses ${input}`, () => assert.deepEqual(parseLink(input), want));

const bad = [
  ["", /Paste/], ["hello world", /link/], ["https://kick.com/", /isn't a channel/], ["https://kick.com/categories/games", /isn't a channel/],
  ["https://kick.com/xqc/videos/01a22426", /cut off/], ["https://www.tiktok.com/@someone", /not a whole profile/],
  ["https://www.tiktok.com/@someone/photo/7697307919943060767", /slideshow/], ["https://www.instagram.com/natgeo/", /Profiles need a login/],
  ["https://www.instagram.com/stories/natgeo/1", /stories/], ["https://youtu.be/abc", /desktop app/], ["https://vimeo.com/1", /Only Kick/],
  ["https://www.facebook.com/nasa", /Whole pages need/],
];
for (const [input, re] of bad) test(`rejects ${input || "(empty)"}`, () => assert.throws(() => parseLink(input), (e) => e instanceof LinkError && re.test(e.message)));

test("UUIDv7 ids hold the broadcast start time", () => {
  assert.equal(new Date(uuidv7Time("01a22426-b818-7572-ad81-fc83183561e9")).toISOString(), "2026-11-28T21:54:07.000Z");
  assert.equal(uuidv7Time("ab50658c-3257-4bbc-a1a0-fa82a30c3f70"), null);
});

test("file names are safe", () => {
  assert.equal(safeFileName('a/b: "c"? ... '), "a_b_ _c__.mp4");
  assert.equal(safeFileName(""), "video.mp4");
  assert.equal(safeFileName("x".repeat(300)).length, 154);
});
