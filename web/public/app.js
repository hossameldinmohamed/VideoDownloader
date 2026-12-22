import { LinkError, parseLink, safeFileName } from "./lib/links.js";
import { KickError, kickChannel, kickClip, kickClips, kickQualities, kickSearch, kickVideos, kickVod } from "./lib/kick.js";
import { fileSink, memorySink, saveHls, saveRelayed } from "./lib/save.js";
import { reasonOf, report } from "./lib/usage.js";

const $ = (id) => document.getElementById(id);
const PLATFORM = { kick: "Kick", tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook" };
// Without a folder (Chrome/Edge only) a file is held in memory until it's done.
const MEMORY_LIMIT = 1.8e9;
const CAN_PICK_FOLDER = typeof window.showDirectoryPicker === "function";
const CAN_PICK_FILE = typeof window.showSaveFilePicker === "function";
// Kick's usual bitrates per quality, for estimates before a broadcast's own qualities are loaded.
const KICK_RATE = { best: 9e6, 1080: 9e6, 720: 3.5e6, 480: 1.5e6, 360: 0.9e6 };

// ---------------------------------------------------------------- storage (this browser only)

const store = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode or full */ }
  },
};

const options = { quality: "720", naming: "channel_title", parallel: "2", ...store.get("vidstash.options", {}) };
let saved = store.get("vidstash.history", []); // finished downloads, newest first
let recent = store.get("vidstash.recent", []); // channels and videos looked up, newest first
let folder = null;          // a folder picked this session (Chrome/Edge)
let pickedPlatform = "auto";
let current = null;         // the single video on show
let channel = null;         // the Kick channel on show
const jobs = [];

// ---------------------------------------------------------------- formatting

function fmtDuration(sec) {
  if (sec == null || Number.isNaN(sec)) return "";
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
function fmtBytes(n) {
  if (!n) return "";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`;
}
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const isoDay = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : "");
const fmtCount = (n) => new Intl.NumberFormat(undefined, { notation: "compact" }).format(n);
const fmtViews = (n) => (n == null ? "" : `${fmtCount(n)} views`);
const joinMeta = (...parts) => parts.filter(Boolean).join(" · ");

/** "1:02:03", "62:03" or "75" (minutes) → seconds; "" → null; anything else → NaN. */
function parseTime(text) {
  const t = String(text || "").trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t) * 60;
  if (!/^\d+(:\d{1,2}){1,2}$/.test(t)) return NaN;
  return t.split(":").map(Number).reduce((acc, n) => acc * 60 + n, 0);
}

function fileName({ channel: ch, title, date }, suffix = "") {
  const parts = {
    channel_title: [ch, title],
    title: [title],
    date_title: [isoDay(date), title],
  }[options.naming] || [ch, title];
  return safeFileName(parts.filter(Boolean).join(" - ") + suffix);
}

/** An <img> that tries each picture in turn and removes itself if none load. */
function picture(srcs) {
  const list = (Array.isArray(srcs) ? srcs : [srcs]).filter(Boolean);
  if (!list.length) return null;
  const img = Object.assign(document.createElement("img"), { alt: "", loading: "lazy", referrerPolicy: "no-referrer" });
  let i = 0;
  img.addEventListener("error", () => { if (++i < list.length) img.src = list[i]; else img.remove(); });
  img.src = list[0];
  return img;
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

const ICONS = {
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
};
function iconButton(icon, label) {
  const b = el("button", "icon-btn");
  b.type = "button";
  b.innerHTML = ICONS[icon];
  b.setAttribute("aria-label", label);
  b.title = label;
  return b;
}

// ---------------------------------------------------------------- status + views

const DESKTOP_APP = "https://github.com/hossameldinmohamed/VideoDownloader";

/** link: optional { href, label } shown after the text. */
function status(text, kind = "", link = null) {
  const box = $("status");
  box.hidden = !text;
  box.textContent = text || "";
  if (text && link) {
    box.append(" ", Object.assign(el("a", null, link.label), { href: link.href, rel: "noopener" }));
  }
  box.className = `status ${kind}`;
}
function busy(on) {
  $("go").classList.toggle("busy", on);
  $("go").disabled = on;
}
function friendly(e) {
  if (e instanceof LinkError || e instanceof KickError) return e.message;
  if (e?.name === "AbortError") return "";
  if (e instanceof TypeError && /fetch/i.test(e.message)) return "Couldn't reach the site. Check your connection, or turn off a blocker for this page.";
  return e?.message || "Something went wrong. Try again.";
}

function showView(name) {
  for (const t of document.querySelectorAll(".tab[data-view]")) {
    if (t.dataset.view === name) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  }
  $("view-download").hidden = name !== "download";
  $("view-history").hidden = name !== "history";
  $("sites").hidden = name !== "download";
  if (name === "history") renderHistory();
  updateSelectBar();
}

// ---------------------------------------------------------------- options

const QUALITY_LABEL = { best: "Best quality", 1080: "Up to 1080p", 720: "Up to 720p", 480: "Up to 480p", 360: "Up to 360p" };
const NAMING_LABEL = { channel_title: "Channel - Title", title: "Title", date_title: "Date - Title" };

function renderOptions() {
  for (const [id, key] of [["opt-quality", "quality"], ["opt-naming", "naming"], ["opt-parallel", "parallel"]]) {
    for (const b of $(id).querySelectorAll("button")) {
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(b.dataset.value === String(options[key])));
    }
  }
  $("folder-name").textContent = folder ? `Folder “${folder.name}”` : "Your Downloads";
  $("folder-pick").hidden = !CAN_PICK_FOLDER;
  $("folder-pick").textContent = folder ? "Change folder…" : "Choose a folder…";
  $("folder-reset").hidden = !folder;
  $("folder-help").textContent = CAN_PICK_FOLDER
    ? "Pick a folder and videos are written straight into it, any size, without filling the browser's memory."
    : "This browser saves to your Downloads and holds each video in memory until it's done, so for long Kick broadcasts pick a lower quality or a part.";
  const pills = [
    pickedPlatform !== "auto" ? `Site · ${PLATFORM[pickedPlatform]}` : null,
    `Quality · ${options.quality === "best" ? "Best" : `${options.quality}p`}`,
    `Names · ${NAMING_LABEL[options.naming]}`,
    `${options.parallel} at once`,
    `Save to · ${folder ? folder.name : "Downloads"}`,
  ];
  $("option-pills").replaceChildren(...pills.filter(Boolean).map((p) => el("span", "pill", p)));
}

function bindSeg(id, key) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button[data-value]");
    if (!b) return;
    options[key] = b.dataset.value;
    store.set("vidstash.options", options);
    renderOptions();
    if (key === "parallel") pump();
    if (key === "quality") {
      if (current?.platform === "kick") pickDefaultQuality();
      else if (current) pickDefaultFile();
      updateSelectBar();
    }
  });
}

// ---------------------------------------------------------------- lookup

function detect(text) {
  try {
    return parseLink(text, pickedPlatform).platform;
  } catch {
    return null;
  }
}

function syncInput() {
  const input = $("link");
  $("clear").hidden = !input.value;
  $("paste").hidden = Boolean(input.value) || !navigator.clipboard?.readText;
  const found = input.value ? detect(input.value) : null;
  for (const c of document.querySelectorAll(".chip")) c.classList.toggle("detected", c.dataset.platform === found);
  const badge = $("detected");
  badge.hidden = !found;
  if (found) {
    badge.className = `detected${found === "instagram" ? " off" : ""}`;
    badge.replaceChildren(el("i", `dot ${found}`), found === "instagram" ? "Instagram: desktop app" : PLATFORM[found]);
  }
}

async function lookup(text) {
  closeSuggest();
  status("");
  let link;
  try {
    link = parseLink(text, pickedPlatform);
  } catch (e) {
    if (text.trim()) report("find", "unknown", "failed", reasonOf(e));
    status(friendly(e), "error", /desktop app/.test(e?.message) ? { href: DESKTOP_APP, label: "Get the desktop app →" } : null);
    return;
  }
  if (link.platform === "instagram") {
    report("find", "instagram", "failed", "desktop-only");
    // Instagram refuses requests from the relay's servers; see INSTAGRAM_ON in src/worker.js.
    status("Instagram blocks downloads from web servers, so Instagram reels need the free Vidstash desktop app, which runs on your own computer.",
      "error", { href: DESKTOP_APP, label: "Get the desktop app →" });
    return;
  }
  window.history.replaceState(null, "", `?${new URLSearchParams({ url: text.trim() })}`);
  // Hide the previous video at once, so its Download button can't save the wrong one.
  $("result").hidden = true;
  current = null;
  busy(true);
  try {
    if (link.platform === "kick" && link.kind === "channel") {
      $("result").hidden = true;
      current = null;
      await showChannel(link.slug, link.tab);
      remember({ key: `kick:${channel.slug}`, query: `kick.com/${channel.slug}`, title: channel.name, sub: "Kick channel", image: channel.avatar, platform: "kick" });
    } else if (link.platform === "kick") {
      const item = link.kind === "vod" ? await kickVod(link.slug, link.id) : await kickClip(link.id);
      if (!item.channel) item.channel = (await kickChannel(item.slug).catch(() => null))?.name;
      hideChannel();
      await showKick(item);
      remember({ key: `kick:${item.id}`, query: text.trim(), title: item.title, sub: joinMeta("Kick", item.channel || item.slug), image: item.thumbnails?.[0], platform: "kick" });
    } else {
      const r = await fetch(`/api/info?url=${encodeURIComponent(link.url)}`);
      const data = await r.json().catch(() => ({ error: "The relay didn't answer. Try again in a minute." }));
      if (!r.ok || data.error) throw Object.assign(new Error(data.error || `Error ${r.status}`), { status: r.status });
      hideChannel();
      showSocial(data, link.url);
      remember({ key: `${data.platform}:${data.id}`, query: link.url, title: data.title, sub: joinMeta(PLATFORM[data.platform], data.authorName || data.author), image: data.thumbnail, platform: data.platform });
    }
    report("find", link.platform, "ok");
  } catch (e) {
    if (e?.name !== "AbortError") report("find", link.platform, "failed", reasonOf(e));
    status(friendly(e), "error");
  } finally {
    busy(false);
  }
}

// ---------------------------------------------------------------- the single video card

function fillCard({ platform, title, thumbnail, duration, meta, original, wide }) {
  $("r-platform").textContent = PLATFORM[platform];
  $("r-platform").className = `badge ${platform}`;
  const media = document.querySelector(".result-media");
  media.querySelector("img")?.remove();
  const img = picture(thumbnail);
  if (img) media.prepend(img);
  setFrame(thumbnail);
  media.classList.toggle("wide", wide);
  $("r-duration").hidden = !duration;
  $("r-duration").textContent = fmtDuration(duration);
  $("r-title").textContent = title;
  $("r-meta").textContent = meta;
  $("r-open").href = original;
  $("r-files").replaceChildren();
  $("r-kick").hidden = true;
  $("r-save").disabled = false;
  $("result").hidden = false;
  $("result").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

const savedKey = (platform, id) => `${platform}:${id}`;
const isSaved = (platform, id) => saved.some((h) => h.key === savedKey(platform, id));

function showSocial(info, original) {
  current = { platform: info.platform, info, original };
  const who = info.authorName && info.author ? `${info.authorName} (${info.author})` : info.authorName || info.author;
  fillCard({
    platform: info.platform,
    title: info.title,
    thumbnail: info.thumbnail,
    duration: info.duration,
    meta: joinMeta(who, fmtDate(info.date), info.muted ? "no sound on Facebook" : "", isSaved(info.platform, info.id) ? "saved before" : ""),
    original,
    wide: false,
  });
  if (info.files.length > 1) {
    $("r-files").replaceChildren(...info.files.map((f, i) => {
      const label = el("label", "file-opt");
      const radio = Object.assign(document.createElement("input"), { type: "radio", name: "file", value: String(i) });
      label.append(radio, el("span", null, f.label), el("span", "size", fmtBytes(f.size)));
      return label;
    }));
  }
  pickDefaultFile();
}

/** The file that matches the quality option: the SD one when a small quality is picked. */
function pickDefaultFile() {
  const files = current.info.files;
  const small = ["480", "360"].includes(options.quality);
  const i = Math.max(0, small ? files.findIndex((f) => f.quality === "SD") : 0);
  const radio = document.querySelector(`#r-files input[value="${i}"]`);
  if (radio) radio.checked = true;
  const f = files[i];
  $("r-save").querySelector("span").textContent = files.length > 1 || !f.size ? "Download" : `Download (${fmtBytes(f.size)})`;
}

async function showKick(item) {
  current = { platform: "kick", item, qualities: [] };
  fillCard({
    platform: "kick",
    title: item.title,
    thumbnail: item.thumbnails,
    duration: item.duration,
    meta: joinMeta(item.channel || channel?.name || item.slug, fmtDate(item.date), fmtViews(item.views), isSaved("kick", item.id) ? "saved before" : ""),
    original: item.kind === "clip" ? `https://kick.com/${item.slug}/clips/${item.id}` : `https://kick.com/${item.slug}/videos`,
    wide: true,
  });
  $("r-save").querySelector("span").textContent = "Download";
  $("r-kick").hidden = false;
  $("r-range").hidden = item.kind !== "vod";
  $("r-from").value = "";
  $("r-to").value = "";
  const select = $("r-quality");
  select.replaceChildren(new Option("Loading qualities…", ""));
  select.disabled = true;
  $("r-save").disabled = true;
  $("r-estimate").textContent = "";
  const qualities = await kickQualities(item.source);
  if (current?.item !== item) return;
  current.qualities = qualities;
  select.replaceChildren(...qualities.map((q, i) => new Option(q.label, String(i))));
  select.disabled = qualities.length < 2;
  pickDefaultQuality();
}

function qualityIndex(qualities) {
  if (options.quality === "best") return 0;
  const max = Number(options.quality);
  const i = qualities.findIndex((q) => !q.height || q.height <= max);
  return i >= 0 ? i : qualities.length - 1;
}

function pickDefaultQuality() {
  if (!current?.qualities?.length) return;
  $("r-quality").value = String(qualityIndex(current.qualities));
  updateEstimate();
}

function kickChoice() {
  const q = current.qualities[Number($("r-quality").value) || 0];
  const from = parseTime($("r-from").value);
  const to = parseTime($("r-to").value);
  return { q, from, to, total: current.item.duration || null };
}

const estimateBytes = (q, seconds) => (q?.bandwidth && seconds ? (q.bandwidth / 8) * seconds : null);

function updateEstimate() {
  if (current?.platform !== "kick" || !current.qualities.length) return;
  const { q, from, to, total } = kickChoice();
  const box = $("r-estimate");
  box.className = "estimate";
  $("r-save").disabled = false;
  const start = from ?? 0;
  if (Number.isNaN(from) || Number.isNaN(to) || (to != null && to <= start) || (total && start >= total)) {
    box.textContent = "Write the times as h:mm:ss (1:30:00) or minutes (90), with the start before the end"
      + (total ? ` and within ${fmtDuration(total)}.` : ".");
    box.classList.add("warn");
    $("r-save").disabled = true;
    return;
  }
  const end = Math.min(to ?? total ?? 0, total ?? Infinity);
  const length = Math.max(0, end - start);
  const bytes = estimateBytes(q, length);
  current.estimate = bytes;
  const part = current.item.kind === "vod" && (from || to != null) ? `${fmtDuration(start)} to ${fmtDuration(end)} (${fmtDuration(length)})` : fmtDuration(total);
  box.textContent = joinMeta(part, bytes ? `about ${fmtBytes(bytes)}` : "");
  if (bytes && bytes > MEMORY_LIMIT && !folder && !CAN_PICK_FILE) {
    box.textContent += ". Too big for this browser to hold: pick a lower quality or a shorter part, or use Chrome or Edge on a computer.";
    box.classList.add("warn");
    $("r-save").disabled = true;
  }
}

// ---------------------------------------------------------------- Kick channel

function hideChannel() {
  $("channel").hidden = true;
  channel = null;
  updateSelectBar();
}

async function showChannel(slug, tab) {
  const info = await kickChannel(slug);
  channel = { ...info, lists: {}, tab: tab || "videos", selected: new Map() };
  $("c-avatar").replaceChildren(...[picture(info.avatar)].filter(Boolean));
  $("c-name").textContent = info.name;
  $("c-meta").textContent = joinMeta(
    info.followers != null ? `${fmtCount(info.followers)} followers` : "",
    info.live ? "Live now: today's stream can be saved once it ends" : "",
  );
  $("c-open").href = `https://kick.com/${info.slug}`;
  $("c-count-videos").textContent = "";
  $("c-count-clips").textContent = "";
  $("channel").hidden = false;
  await showTab(channel.tab);
  $("channel").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function showTab(tab) {
  const ch = channel;
  ch.tab = tab;
  for (const b of document.querySelectorAll("#channel .seg button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  const grid = $("c-grid");
  $("c-empty").hidden = true;
  if (!ch.lists[tab]) {
    grid.replaceChildren(...Array.from({ length: 6 }, () => el("div", "skeleton")));
    try {
      ch.lists[tab] = tab === "videos" ? await kickVideos(ch.slug) : await kickClips(ch.slug);
    } catch (e) {
      grid.replaceChildren();
      $("c-empty").textContent = friendly(e);
      $("c-empty").hidden = false;
      return;
    }
    if (channel !== ch) return;
    $(`c-count-${tab}`).textContent = String(ch.lists[tab].length);
  }
  if (ch.tab !== tab) return;
  const list = ch.lists[tab];
  if (list[0]) setFrame(list[0].thumbnails);
  grid.replaceChildren(...list.map((item) => tile({ ...item, channel: ch.name })));
  if (!list.length) {
    $("c-empty").textContent = tab === "videos"
      ? "No past broadcasts. Kick keeps them for about 30 days, and some channels turn them off."
      : "No clips yet.";
    $("c-empty").hidden = false;
  }
  updateSelectBar();
}

function tile(item) {
  const t = el("div", "tile");
  t.tabIndex = 0;
  t.setAttribute("role", "button");
  t.setAttribute("aria-pressed", String(channel.selected.has(item.id)));
  const media = el("div", "tile-media");
  const img = picture(item.thumbnails);
  if (img) media.append(img);
  const check = el("span", "check");
  check.innerHTML = ICONS.check;
  media.append(check, el("span", "duration", fmtDuration(item.duration)));
  const body = el("div", "tile-body");
  body.append(el("span", "tile-title", item.title));
  const meta = el("span", "tile-meta", joinMeta(fmtDate(item.date), fmtViews(item.views)));
  if (isSaved("kick", item.id)) meta.prepend(el("span", "tile-done", "Saved · "));
  body.append(meta);
  const actions = el("div", "tile-actions");
  const part = el("button", "link-btn", item.kind === "vod" ? "Part or quality…" : "Quality…");
  part.type = "button";
  part.addEventListener("click", async (e) => {
    e.stopPropagation();
    status("");
    try {
      await showKick(item);
    } catch (err) {
      status(friendly(err), "error");
    }
  });
  actions.append(part);
  body.append(actions);
  t.append(media, body);
  const toggle = () => {
    if (channel.selected.has(item.id)) channel.selected.delete(item.id);
    else channel.selected.set(item.id, item);
    t.setAttribute("aria-pressed", String(channel.selected.has(item.id)));
    updateSelectBar();
  };
  t.addEventListener("click", toggle);
  t.addEventListener("keydown", (e) => {
    if ((e.key === " " || e.key === "Enter") && e.target === t) {
      e.preventDefault();
      toggle();
    }
  });
  return t;
}

function selectionEstimate() {
  const rate = KICK_RATE[options.quality] / 8;
  let total = 0;
  for (const item of channel?.selected.values() || []) total += (item.duration || 0) * rate;
  return total;
}

function updateSelectBar() {
  const n = channel?.selected.size || 0;
  const show = n > 0 && !$("view-download").hidden;
  $("select-bar").hidden = !show;
  document.body.classList.toggle("has-select-bar", show);
  if (!show) return;
  const bytes = selectionEstimate();
  $("sel-text").textContent = joinMeta(`${n} selected`, bytes ? `~${fmtBytes(bytes)}` : "");
}

// ---------------------------------------------------------------- queue

let nextId = 1;

function enqueue(job) {
  Object.assign(job, { id: nextId++, status: "waiting", progress: 0, bytes: 0, error: null });
  jobs.push(job);
  $("queue").append(jobRow(job));
  renderQueueChrome();
  pump();
  return job;
}

function pump() {
  const limit = Number(options.parallel) || 1;
  while (jobs.filter((j) => j.status === "running").length < limit) {
    const job = jobs.find((j) => j.status === "waiting");
    if (!job) break;
    run(job);
  }
}

async function uniqueFile(dir, name) {
  const dot = name.lastIndexOf(".");
  for (let n = 1; n < 100; n++) {
    const candidate = n === 1 ? name : `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
    try {
      await dir.getFileHandle(candidate);
    } catch {
      return dir.getFileHandle(candidate, { create: true });
    }
  }
  return dir.getFileHandle(name, { create: true });
}

async function run(job) {
  job.status = "running";
  job.started = performance.now();
  job.abort = new AbortController();
  job.error = null;
  updateJob(job);
  let sink;
  try {
    if (job.fileHandle) sink = await fileSink(job.fileHandle);
    else if (folder) sink = await fileSink(await uniqueFile(folder, job.name));
    else {
      if (job.estimate && job.estimate > MEMORY_LIMIT) {
        throw new Error("Too big for this browser to hold in memory. Choose a folder in Options (Chrome or Edge), or pick a lower quality or a part.");
      }
      sink = memorySink(job.name, saveBlob);
    }
    job.where = job.fileHandle ? "where you chose" : folder ? `in “${folder.name}”` : "in your Downloads";
    if (job.type === "hls") {
      if (!job.playlistUrl) {
        const qualities = await kickQualities(job.source);
        const q = qualities[qualityIndex(qualities)];
        job.playlistUrl = q.url;
        job.estimate = estimateBytes(q, job.length) || job.estimate;
        job.quality = q.label;
        updateJob(job);
      }
      job.size = await saveHls({
        playlistUrl: job.playlistUrl, from: job.from, to: job.to, sink, signal: job.abort.signal,
        onProgress: (p) => { job.progress = p; job.bytes = job.estimate ? p * job.estimate : 0; updateJob(job); },
      });
    } else {
      job.size = await saveRelayed({
        href: job.href, sink, signal: job.abort.signal,
        onProgress: (p, done, total) => { job.progress = p; job.bytes = done; job.total = total; updateJob(job); },
      });
    }
    job.status = "done";
    job.progress = 1;
    addHistory(job);
    report("save", job.platform, "ok");
  } catch (e) {
    await sink?.abort();
    if (job.abort.signal.aborted || e?.name === "AbortError") {
      job.status = "cancelled";
      report("save", job.platform, "cancelled");
    } else {
      job.status = "failed";
      job.error = friendly(e);
      report("save", job.platform, "failed", reasonOf(e));
    }
  }
  updateJob(job);
  renderQueueChrome();
  pump();
}

function jobRow(job) {
  const li = el("li", "job");
  li.dataset.id = job.id;
  const thumb = el("div", "thumb");
  const img = picture(job.thumbnails);
  if (img) thumb.append(img);
  thumb.append(el("i", `dot ${job.platform}`));
  const body = el("div", "job-body");
  const bar = el("div", "bar");
  bar.append(el("span"));
  body.append(el("span", "job-title", job.title), el("span", "job-sub"), bar);
  const actions = el("div", "job-actions");
  const cancel = iconButton("x", "Cancel");
  const retry = iconButton("retry", "Try again");
  const remove = iconButton("x", "Remove from the list");
  cancel.addEventListener("click", () => {
    if (job.status === "running") job.abort.abort();
    else if (job.status === "waiting") {
      job.status = "cancelled";
      updateJob(job);
      renderQueueChrome();
    }
  });
  retry.addEventListener("click", () => {
    Object.assign(job, { status: "waiting", progress: 0, bytes: 0 });
    updateJob(job);
    pump();
  });
  remove.addEventListener("click", () => {
    jobs.splice(jobs.indexOf(job), 1);
    li.remove();
    renderQueueChrome();
  });
  actions.append(retry, cancel, remove);
  li.append(thumb, body, actions);
  job.row = { li, sub: body.querySelector(".job-sub"), bar: bar.firstChild, cancel, retry, remove };
  updateJob(job);
  return li;
}

function updateJob(job) {
  const r = job.row;
  if (!r) return;
  r.li.className = `job ${job.status}`;
  const active = job.status === "running" || job.status === "waiting";
  r.cancel.hidden = !active;
  r.retry.hidden = !["failed", "cancelled"].includes(job.status);
  r.remove.hidden = active;
  r.bar.style.width = `${Math.round((job.status === "done" ? 1 : job.progress || 0) * 1000) / 10}%`;
  const what = joinMeta(PLATFORM[job.platform], job.channel, job.quality, job.partLabel);
  let text;
  if (job.status === "waiting") text = joinMeta("Waiting", what);
  else if (job.status === "running") {
    const secs = (performance.now() - job.started) / 1000;
    const speed = secs > 1 && job.bytes ? job.bytes / secs : 0;
    const exact = Boolean(job.total);
    const total = job.total || job.estimate;
    const eta = speed && total ? (total - job.bytes) / speed : null;
    text = job.bytes
      ? joinMeta(job.progress != null ? `${Math.floor(job.progress * 100)}%` : "",
        `${exact ? "" : "~"}${fmtBytes(job.bytes)}${total ? ` of ${exact ? "" : "~"}${fmtBytes(total)}` : ""}`,
        speed ? `${fmtBytes(speed)}/s` : "", eta > 2 ? `${fmtDuration(eta)} left` : "")
      : joinMeta("Starting", what);
  } else if (job.status === "done") text = joinMeta(`Saved ${fmtBytes(job.size)} ${job.where}`, what);
  else if (job.status === "failed") text = job.error;
  else text = joinMeta("Cancelled", what);
  r.sub.textContent = text;
}

function renderQueueChrome() {
  $("q-empty").hidden = jobs.length > 0;
  $("q-clear").hidden = !jobs.some((j) => ["done", "cancelled"].includes(j.status));
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = $("saver");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

// ---------------------------------------------------------------- starting downloads

async function downloadCurrent() {
  if (!current) return;
  status("");
  if (current.platform !== "kick") {
    const { info, original } = current;
    const picked = document.querySelector("#r-files input:checked");
    const file = info.files[picked ? Number(picked.value) : 0];
    const ch = info.authorName || info.author;
    enqueue({
      type: "relay", platform: info.platform, key: savedKey(info.platform, info.id), title: info.title, channel: ch,
      thumbnails: [info.thumbnail], original, href: file.href, total: file.size || 0,
      name: fileName({ channel: ch, title: info.title, date: info.date }, info.files.length > 1 && file.quality === "SD" ? " (SD)" : ""),
      quality: info.files.length > 1 ? file.label : null,
    });
  } else {
    const { item } = current;
    const { q, from, to, total } = kickChoice();
    const start = from ?? 0;
    const end = to != null ? Math.min(to, total ?? to) : total;
    const isPart = item.kind === "vod" && Boolean(from || to != null);
    const partLabel = isPart ? `${fmtDuration(start)}–${fmtDuration(end)}` : null;
    const name = fileName({ channel: item.channel || channel?.name || item.slug, title: item.title, date: item.date },
      isPart ? ` (${partLabel.replace(/:/g, ".")})` : "");
    let fileHandle = null;
    // A big single file in Chrome/Edge without a folder: ask where to save it, while the click still counts.
    if (!folder && CAN_PICK_FILE && current.estimate && current.estimate > 250e6) {
      try {
        fileHandle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: "MP4 video", accept: { "video/mp4": [".mp4"] } }] });
      } catch (e) {
        if (e?.name === "AbortError") return;
      }
    }
    enqueue({
      type: "hls", platform: "kick", key: savedKey("kick", item.id), title: item.title, channel: item.channel || channel?.name,
      thumbnails: item.thumbnails, original: $("r-open").href, playlistUrl: q.url, quality: q.label,
      from: from || null, to: isPart && to != null ? to : null, length: end - start, estimate: current.estimate, partLabel, name, fileHandle,
    });
  }
  $("queue").lastElementChild?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function downloadSelection() {
  if (!channel?.selected.size) return;
  const items = [...channel.selected.values()];
  // Several big files in Chrome/Edge: pick one folder for all of them, while the click still counts.
  if (!folder && CAN_PICK_FOLDER && selectionEstimate() > 500e6) {
    try {
      folder = await window.showDirectoryPicker({ mode: "readwrite", id: "vidstash" });
      renderOptions();
    } catch (e) {
      if (e?.name === "AbortError") return;
    }
  }
  for (const item of items) {
    enqueue({
      type: "hls", platform: "kick", key: savedKey("kick", item.id), title: item.title, channel: channel.name,
      thumbnails: item.thumbnails,
      original: item.kind === "clip" ? `https://kick.com/${item.slug}/clips/${item.id}` : `https://kick.com/${item.slug}/videos`,
      source: item.source, length: item.duration, estimate: (item.duration || 0) * (KICK_RATE[options.quality] / 8),
      name: fileName({ channel: channel.name, title: item.title, date: item.date }),
    });
  }
  channel.selected.clear();
  for (const t of document.querySelectorAll("#c-grid .tile")) t.setAttribute("aria-pressed", "false");
  updateSelectBar();
  $("queue").scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---------------------------------------------------------------- history

function addHistory(job) {
  saved = saved.filter((h) => h.key !== job.key);
  saved.unshift({
    key: job.key, title: job.title, channel: job.channel || null, platform: job.platform, original: job.original,
    thumbnail: (job.thumbnails || []).find(Boolean) || null, size: job.size || null, at: Date.now(), part: job.partLabel || null,
  });
  saved = saved.slice(0, 300);
  store.set("vidstash.history", saved);
  renderHistoryCount();
}

function renderHistoryCount() {
  $("history-count").hidden = !saved.length;
  $("history-count").textContent = saved.length ? String(saved.length) : "";
}

function renderHistory() {
  const q = $("h-filter").value.trim().toLowerCase();
  const list = saved.filter((h) => !q || `${h.title} ${h.channel || ""}`.toLowerCase().includes(q));
  $("history").replaceChildren(...list.map((h) => {
    const li = el("li", "hist");
    const thumb = el("div", "thumb");
    const img = picture(h.thumbnail);
    if (img) thumb.append(img);
    thumb.append(el("i", `dot ${h.platform}`));
    const body = el("div", "hist-body");
    body.append(el("span", "hist-title", h.title),
      el("span", "hist-sub", joinMeta(PLATFORM[h.platform], h.channel, h.part, fmtBytes(h.size), `saved ${fmtDate(h.at)}`)));
    const actions = el("div", "hist-actions");
    const again = iconButton("search", "Find it again");
    again.addEventListener("click", () => {
      $("link").value = h.original;
      syncInput();
      showView("download");
      lookup(h.original);
    });
    const open = Object.assign(el("a", "icon-btn"), { href: h.original, target: "_blank", rel: "noopener noreferrer", title: `Open on ${PLATFORM[h.platform]}` });
    open.innerHTML = ICONS.open;
    open.setAttribute("aria-label", `Open on ${PLATFORM[h.platform]}`);
    actions.append(again, open);
    li.append(thumb, body, actions);
    return li;
  }));
  $("h-empty").hidden = saved.length > 0;
  $("h-filter").hidden = saved.length < 6;
  $("h-clear").hidden = !saved.length;
}

// ---------------------------------------------------------------- suggestions: recent searches + Kick channels

function remember(entry) {
  recent = [{ ...entry, at: Date.now() }, ...recent.filter((r) => r.key !== entry.key)].slice(0, 40);
  store.set("vidstash.recent", recent);
}

const suggestBox = $("suggest");
const searchCache = new Map();
let suggestItems = [];
let suggestActive = -1;
let searchTimer = null;
let searchAbort = null;

function marked(text, q) {
  const span = el("span", "sg-title");
  const i = q ? text.toLowerCase().indexOf(q) : -1;
  if (i < 0) span.textContent = text;
  else span.append(text.slice(0, i), el("mark", null, text.slice(i, i + q.length)), text.slice(i + q.length));
  return span;
}

function closeSuggest() {
  suggestBox.hidden = true;
  suggestBox.replaceChildren();
  suggestActive = -1;
  $("link").setAttribute("aria-expanded", "false");
  $("link").removeAttribute("aria-activedescendant");
}

function plainName(raw) {
  return /^@?[\w-]{2,40}$/.test(raw) ? raw.replace(/^@/, "").toLowerCase() : null;
}

function renderSuggest() {
  const input = $("link");
  if (document.activeElement !== input || $("go").disabled) return closeSuggest();
  const raw = input.value.trim();
  const q = raw.toLowerCase();
  const name = plainName(raw);
  const rec = recent.filter((r) => !q || r.title.toLowerCase().includes(q) || r.query.toLowerCase().includes(q)).slice(0, q ? 4 : 6);
  const channels = (name && searchCache.get(name)) || [];
  const chans = channels.filter((c) => !rec.some((r) => r.key === `kick:${c.slug}`));
  suggestItems = [
    ...rec.map((r) => ({ ...r, type: "recent" })),
    ...chans.map((c) => ({
      type: "channel", key: `kick:${c.slug}`, query: `kick.com/${c.slug}`, title: c.name, image: c.avatar, platform: "kick",
      sub: joinMeta("Kick channel", c.followers != null ? `${fmtCount(c.followers)} followers` : "", c.live ? "live now" : ""),
    })),
  ];
  if (!suggestItems.length) return closeSuggest();
  suggestActive = Math.min(suggestActive, suggestItems.length - 1);
  const nodes = [];
  suggestItems.forEach((item, i) => {
    if (i === 0 && rec.length) nodes.push(Object.assign(el("li", "sg-head", q ? "Recent" : "Recent searches"), { role: "presentation" }));
    if (i === rec.length && chans.length) nodes.push(Object.assign(el("li", "sg-head", "Kick channels"), { role: "presentation" }));
    const li = el("li", "sg-item");
    li.id = `sg-${i}`;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", String(i === suggestActive));
    const media = el("span", `sg-media ${item.type === "channel" ? "round" : ""}`);
    const img = picture(item.image);
    if (img) media.append(img);
    else media.append(el("span", "sg-initial", (item.title || "?").slice(0, 1).toUpperCase()));
    media.append(el("i", `dot ${item.platform}`));
    const text = el("span", "sg-text");
    text.append(marked(item.title, q), el("span", "sg-sub", item.sub || ""));
    li.append(media, text);
    if (item.type === "recent") {
      const x = iconButton("x", "Remove from recent searches");
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        recent = recent.filter((r) => r.key !== item.key);
        store.set("vidstash.recent", recent);
        renderSuggest();
      });
      li.append(x);
    }
    li.addEventListener("click", () => chooseSuggestion(i));
    nodes.push(li);
  });
  suggestBox.replaceChildren(...nodes);
  suggestBox.hidden = false;
  input.setAttribute("aria-expanded", "true");
  if (suggestActive >= 0) input.setAttribute("aria-activedescendant", `sg-${suggestActive}`);
  else input.removeAttribute("aria-activedescendant");
}

function searchChannels() {
  clearTimeout(searchTimer);
  const name = plainName($("link").value.trim());
  if (!name || searchCache.has(name)) return;
  searchTimer = setTimeout(async () => {
    searchAbort?.abort();
    searchAbort = new AbortController();
    try {
      searchCache.set(name, await kickSearch(name, { signal: searchAbort.signal }));
      if (plainName($("link").value.trim()) === name) renderSuggest();
    } catch { /* offline or cancelled: recent searches still show */ }
  }, 220);
}

function chooseSuggestion(i) {
  const item = suggestItems[i];
  if (!item) return;
  $("link").value = item.query;
  syncInput();
  closeSuggest();
  lookup(item.query);
}

$("link").addEventListener("focus", renderSuggest);
$("link").addEventListener("input", () => { suggestActive = -1; renderSuggest(); searchChannels(); });
$("link").addEventListener("blur", () => setTimeout(closeSuggest, 120));
suggestBox.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the box while choosing
$("link").addEventListener("keydown", (e) => {
  if (suggestBox.hidden) {
    if (e.key === "ArrowDown") renderSuggest();
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const n = suggestItems.length;
    suggestActive = e.key === "ArrowDown" ? (suggestActive + 1) % n : (suggestActive - 1 + n) % n;
    renderSuggest();
    $(`sg-${suggestActive}`)?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter" && suggestActive >= 0) {
    e.preventDefault();
    chooseSuggestion(suggestActive);
  } else if (e.key === "Escape") {
    closeSuggest();
  }
});

// ---------------------------------------------------------------- wiring

$("finder").addEventListener("submit", (e) => {
  e.preventDefault();
  lookup($("link").value);
});
$("link").addEventListener("input", syncInput);
$("link").addEventListener("paste", () => setTimeout(() => {
  syncInput();
  if (/^\s*https?:\/\/\S+\s*$/.test($("link").value)) lookup($("link").value);
}, 0));
$("clear").addEventListener("click", () => {
  $("link").value = "";
  syncInput();
  $("link").focus();
});
$("paste").addEventListener("click", async () => {
  try {
    $("link").value = (await navigator.clipboard.readText()).trim();
    syncInput();
    if ($("link").value) lookup($("link").value);
  } catch {
    $("link").focus();
  }
});
const PLACEHOLDER = {
  auto: "Paste a Kick, TikTok or Facebook link",
  kick: "A Kick channel name, or a channel, broadcast or clip link",
  tiktok: "tiktok.com/@user/video/… or vm.tiktok.com/…",
  facebook: "facebook.com/reel/… · facebook.com/watch?v=… · fb.watch/…",
};
for (const chip of document.querySelectorAll(".chip")) {
  chip.addEventListener("click", () => {
    pickedPlatform = chip.dataset.platform;
    for (const c of document.querySelectorAll(".chip")) c.setAttribute("aria-checked", String(c === chip));
    $("link").placeholder = PLACEHOLDER[pickedPlatform];
    renderOptions();
    syncInput();
    $("link").focus();
  });
}
for (const t of document.querySelectorAll(".tab[data-view]")) t.addEventListener("click", () => showView(t.dataset.view));
bindSeg("opt-quality", "quality");
bindSeg("opt-naming", "naming");
bindSeg("opt-parallel", "parallel");
$("folder-pick").addEventListener("click", async () => {
  try {
    folder = await window.showDirectoryPicker({ mode: "readwrite", id: "vidstash" });
    renderOptions();
    updateEstimate();
  } catch { /* closed */ }
});
$("folder-reset").addEventListener("click", () => {
  folder = null;
  renderOptions();
  updateEstimate();
});
$("r-quality").addEventListener("change", updateEstimate);
$("r-from").addEventListener("input", updateEstimate);
$("r-to").addEventListener("input", updateEstimate);
$("r-save").addEventListener("click", downloadCurrent);
for (const b of document.querySelectorAll("#channel .seg button")) b.addEventListener("click", () => channel && showTab(b.dataset.tab));
$("c-all").addEventListener("click", () => {
  for (const item of channel?.lists[channel.tab] || []) channel.selected.set(item.id, item);
  for (const t of document.querySelectorAll("#c-grid .tile")) t.setAttribute("aria-pressed", "true");
  updateSelectBar();
});
$("c-none").addEventListener("click", () => {
  channel?.selected.clear();
  for (const t of document.querySelectorAll("#c-grid .tile")) t.setAttribute("aria-pressed", "false");
  updateSelectBar();
});
$("sel-download").addEventListener("click", downloadSelection);
$("q-clear").addEventListener("click", () => {
  for (const j of jobs.filter((x) => ["done", "cancelled"].includes(x.status))) {
    jobs.splice(jobs.indexOf(j), 1);
    j.row.li.remove();
  }
  renderQueueChrome();
});
$("h-filter").addEventListener("input", renderHistory);
$("h-clear").addEventListener("click", () => {
  if (!confirm("Clear your download history in this browser? Your saved videos stay where they are.")) return;
  saved = [];
  store.set("vidstash.history", saved);
  renderHistory();
  renderHistoryCount();
});
function syncThemeButton() {
  $("theme-toggle").textContent = document.documentElement.dataset.theme === "dark" ? "Light" : "Dark";
}
$("theme-toggle").addEventListener("click", () => {
  const root = document.documentElement;
  if (root.dataset.theme === "dark") delete root.dataset.theme;
  else root.dataset.theme = "dark";
  try { localStorage.setItem("theme", root.dataset.theme || "light"); } catch { /* private mode */ }
  syncThemeButton();
});
syncThemeButton();

// The video you just found steps into the headline: "Keep [this] before it's gone."
function setFrame(srcs) {
  const frame = $("frame");
  if (!frame) return;
  const img = picture(srcs);
  if (!img) return;
  img.loading = "eager";
  frame.classList.remove("shutter");
  frame.querySelector("img")?.remove();
  frame.append(img);
  void frame.offsetWidth; // restart the shutter
  frame.classList.add("shutter");
}

// Section entrances, once, as each part scrolls in. Without script everything simply shows.
const rising = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (e.isIntersecting) {
      e.target.classList.add("in");
      rising.unobserve(e.target);
    }
  }
}, { rootMargin: "0px 0px -8% 0px" });
document.querySelectorAll(".rise").forEach((n, i) => {
  n.style.transitionDelay = `${(i % 3) * 80}ms`;
  rising.observe(n);
});
window.addEventListener("beforeunload", (e) => {
  if (jobs.some((j) => j.status === "running" || j.status === "waiting")) e.preventDefault();
});

renderOptions();
renderHistoryCount();
renderQueueChrome();
syncInput();
const start = new URLSearchParams(location.search).get("url");
if (start) {
  $("link").value = start;
  syncInput();
  lookup(start);
}
