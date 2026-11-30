import test from "node:test";
import assert from "node:assert/strict";
import { ExtractError, facebookFromHtml, instagramFromHtml, tiktokFromHtml } from "../src/extract.js";
import { kickVod } from "../public/lib/kick.js";

const ttPage = (detail) => `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { "webapp.video-detail": detail } })}</script></html>`;
const ttItem = {
  id: "1", desc: "Hello world\nsecond line", createTime: "1533107692",
  author: { uniqueId: "someone", nickname: "Some One" },
  video: { width: 540, height: 960, duration: 14, cover: "https://p16.tiktokcdn.com/c.jpg", bitrateInfo: [
    { GearName: "adapt_540_1", CodecType: "h265_hvc1", Bitrate: 900, PlayAddr: { Uri: "a", Width: 576, Height: 1024, DataSize: "100", UrlList: ["https://v16.tiktok.com/a"] } },
    { GearName: "normal_720_0", CodecType: "h264", Bitrate: 1700, PlayAddr: { Uri: "b", Width: 540, Height: 960, DataSize: "300", UrlList: ["https://v16.tiktok.com/b"] } },
  ] },
};

test("TikTok: H.264 comes first, details are read", () => {
  const info = tiktokFromHtml(ttPage({ statusCode: 0, itemInfo: { itemStruct: ttItem } }));
  assert.equal(info.title, "Hello world");
  assert.equal(info.author, "@someone");
  assert.equal(info.date, 1533107692000);
  assert.deepEqual(info.formats.map((f) => [f.id, f.codec, f.size]), [["normal_720_0", "h264", 300], ["adapt_540_1", "h265", 100]]);
});

test("TikTok: errors are explained", () => {
  assert.throws(() => tiktokFromHtml(ttPage({ statusCode: 10204, statusMsg: "item doesn't exist" })), /doesn't exist/);
  assert.throws(() => tiktokFromHtml(ttPage({ statusCode: 0, itemInfo: { itemStruct: { ...ttItem, imagePost: {} } } })), /slideshow/);
  assert.throws(() => tiktokFromHtml("<html>captcha</html>"), (e) => e instanceof ExtractError && e.status === 502);
});

const igPage = (post) => `<script type="application/json" data-sjs>${JSON.stringify({ require: [["x", { __bbox: { result: { data: { xig_polaris_media: { code: "C1", if_not_gated_logged_out: post } } } } }]] })}</script>`;

test("Instagram: reel with caption", () => {
  const info = instagramFromHtml(igPage({ code: "C1", taken_at: 10, original_width: 720, original_height: 1280,
    caption: { text: "Indiana Jones\nmore" }, user: { username: "enbiggen", full_name: "Enbiggen" },
    image_versions2: { candidates: [{ url: "https://scontent.cdninstagram.com/t.jpg" }] },
    video_versions: [{ type: 101, url: "https://scontent.cdninstagram.com/v.mp4" }, { type: 102, url: "https://scontent.cdninstagram.com/s.mp4" }] }));
  assert.equal(info.title, "Indiana Jones");
  assert.equal(info.author, "@enbiggen");
  assert.deepEqual(info.videos.map((v) => [v.url.split("/").pop(), v.height]), [["v.mp4", 1280]]);
});

test("Instagram: carousel keeps only its videos; photos and login walls are explained", () => {
  const info = instagramFromHtml(igPage({ user: {}, carousel_media: [{ video_versions: [{ url: "https://a/1.mp4" }] }, { image_versions2: {} }, { video_versions: [{ url: "https://a/2.mp4" }] }] }));
  assert.equal(info.videos.length, 2);
  assert.throws(() => instagramFromHtml(igPage({ user: {}, image_versions2: {} })), /photo/);
  assert.throws(() => instagramFromHtml("<html></html>"), (e) => e.status === 403);
});

test("Kick: a new-style broadcast link is matched by its start time", async () => {
  const list = [
    { id: 2, session_title: "Other", start_time: "2026-11-25 20:00:00", duration: 1000, source: "https://stream.kick.com/b/media/hls/master.m3u8" },
    { id: 1, session_title: "Wanted", start_time: "2026-11-28 21:54:07", duration: 35443000, views: 5, source: "https://stream.kick.com/a/media/hls/master.m3u8" },
  ];
  const fetchFn = async (url) => {
    assert.equal(url, "https://kick.com/api/v2/channels/xqc/videos");
    return new Response(JSON.stringify(list), { status: 200 });
  };
  const v = await kickVod("xqc", "01a22426-b818-7572-ad81-fc83183561e9", fetchFn);
  assert.equal(v.title, "Wanted");
  assert.equal(v.duration, 35443);
  assert.equal(v.thumbnails[0], "https://stream.kick.com/a/media/thumbnails/thumb10.jpg");
  await assert.rejects(kickVod("xqc", "01a00000-b818-7572-ad81-fc83183561e9", fetchFn), /Couldn't find that broadcast/);
});

test("Facebook: HD and SD files, caption, page name, the right video on a busy page", () => {
  const other = '"video_id":"999","browser_native_hd_url":"https:\\/\\/video.xx.fbcdn.net\\/other.mp4"';
  const html = `<meta property="og:title" content="9.9K views &#xb7; 339 reactions | Caf&#xe9; time | Some Page">
<meta property="og:description" content="Caf&#xe9; time\nmore">${other} filler
"video_id":"123","browser_native_hd_url":"https:\\/\\/video.xx.fbcdn.net\\/hd.mp4","browser_native_sd_url":"https:\\/\\/video.xx.fbcdn.net\\/sd.mp4",
"playable_duration_in_ms":9579,"publish_time":1637502604,"audio_availability":"AVAILABLE_BUT_MUTED"`;
  const info = facebookFromHtml(html, "123");
  assert.equal(info.title, "Café time");
  assert.equal(info.authorName, "Some Page");
  assert.equal(info.duration, 10);
  assert.equal(info.muted, true);
  assert.deepEqual(info.videos.map((v) => [v.quality, v.url.split("/").pop()]), [["HD", "hd.mp4"], ["SD", "sd.mp4"]]);
  assert.throws(() => facebookFromHtml("<html>log in</html>", "1"), (e) => e.status === 403 && /login/.test(e.message));
});
