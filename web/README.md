# Vidstash on the web

Paste a Kick, TikTok, Instagram or Facebook link and save the video as an MP4, right in the browser. No install,
no account, nothing stored. Same layout as the desktop app: Download and History tabs, an Options panel, ticking
several Kick broadcasts or clips at once, and a queue with progress, cancel and retry. Type a plain name and it
opens that Kick channel; while you type, the box suggests your recent searches and live Kick channels (from
Kick's own search). Recent searches and saved videos are kept in this browser only. It runs on the
Cloudflare **Workers Free** plan: a static page plus one small function, with no server to run or pay for.

![The web version](../docs/screenshots/web-01-home.png)

![A Kick channel with two broadcasts ticked](../docs/screenshots/web-02-kick-channel.png)

## How it works, per site

| Site | Where the video comes from | Why |
|---|---|---|
| **Kick** (channels, past broadcasts, clips) | **Straight from Kick to the browser.** The page reads `kick.com/api/v2` and the HLS playlist, and [mediabunny](https://mediabunny.dev) writes a standard MP4 (copy, no re-encoding), fetching only the pieces of the chosen part. | Kick's API and video servers send `Access-Control-Allow-Origin`, so any web page may read them. |
| **TikTok** | Through the Worker (`/api/info`, `/api/file`). | TikTok's pages don't allow other sites to read them (no CORS), and its video files only open with the cookies its own page sets and only for `tiktok.com`. A browser can't do either, so the Worker fetches the page, then the file with those cookies, and streams it through. |
| **Instagram** | Through the Worker. | The post details are only in Instagram's own page (no CORS). The Worker reads them and passes the MP4 through, so it downloads like a normal file. |
| **Facebook** (single public reels and videos) | Through the Worker. | Same as Instagram: the page holds an HD and an SD MP4 link. Whole pages are only listed to logged-in people, so they stay in the desktop app. |

Nothing is written anywhere: the Worker streams each file as it arrives.

**Kick details**

- New broadcast links (`kick.com/<channel>/videos/<id>`) use UUIDv7 ids. The API a browser may read
  doesn't know those ids, but a UUIDv7 holds its creation time, which is the broadcast's start time, so
  the page matches it against the channel's broadcast list.
- Broadcasts run for hours. You can save just a part (`1:00:00` to `1:30:00`, or minutes like `90`) and pick the
  quality (720p by default). The cut is made at the nearest key frame (about 2 s), so a 90-second part is 90 seconds.
- **Why not mux.js:** the first version used mux.js, which writes MP4 *fragments* meant for in-browser players.
  ffmpeg played them, but QuickTime, Safari and iPhones saw a 24-hour file with no picture. mediabunny writes a normal
  MP4 with a full index. When changing the Kick saver, open the result in QuickTime (or check it with AVFoundation),
  not only ffprobe: ffprobe accepted the broken files too.
- Chrome and Edge on a computer write straight to a file or a folder you pick (Options → Save to), so any size works.
  Other browsers (Safari, Firefox, phones) keep the file in memory until it's done, so the page blocks anything over
  about 1.8 GB and suggests a lower quality or a shorter part.

**Not supported here** (use the desktop app): YouTube (it only streams with signed URLs that need yt-dlp's JavaScript
solver, and it blocks cloud servers), whole Facebook pages and Instagram profiles (login only), whole TikTok profiles.
The host doesn't change this: these limits come from the sites, so Vercel or another host would hit the same walls.

## Run it locally

```bash
cd web
npm install
npm run dev          # http://localhost:8790, page + Worker on the real Workers runtime
npm test             # link parsing, playlists, TikTok/Instagram/Facebook parsing, Kick id matching
```

## Deploy

```bash
npx wrangler login   # once
npm run deploy       # → https://vidstash.<your-subdomain>.workers.dev
```

For your own domain, uncomment the `routes` line in `wrangler.jsonc` (the zone must be on Cloudflare)
and deploy again.

**Cost and limits.** Workers Free gives 100,000 requests a day. Kick downloads never touch the
Worker. A TikTok, Instagram or Facebook save is two requests (`/api/info` and `/api/file`); TikTok's file request
fetches the page again for fresh cookies. Workers don't charge for bandwidth. A rate limit of 40
requests a minute per visitor (`ratelimits` in `wrangler.jsonc`) keeps one script from using up the
day.

**Things that can break.** These sites change their pages without warning; the parsers are in
`src/extract.js` and `public/lib/kick.js`, with tests in `test/`. Instagram sometimes sends its logged-out
page without the post (the Worker retries once, as for Facebook), and it may treat Cloudflare's addresses more strictly
than a home connection, so check it right after the first deploy.

## Files

| Path | What's there |
|---|---|
| `public/index.html`, `app.js`, `app.css` | The page (plain HTML/CSS/JS, no build step) |
| `public/lib/links.js` | What did the user paste? (shared with the Worker) |
| `public/lib/kick.js`, `m3u8.js` | Kick API (channels, broadcasts, clips, channel search) and its quality list |
| `public/lib/save.js` | Saving: to a picked file/folder or memory; Kick HLS → MP4 with mediabunny |
| `public/vendor/mediabunny.min.mjs` | mediabunny 1.66.5 (MPL-2.0, unmodified), copied by `npm run vendor`; loaded only when a Kick save starts |
| `public/_headers` | CSP and other security headers |
| `src/worker.js`, `src/extract.js` | The Worker: TikTok/Instagram/Facebook lookup and pass-through |
