// Where saved videos go, and how a Kick stream becomes a real MP4.
//
// Kick: mediabunny reads the HLS playlist, fetches only the pieces needed for the chosen part,
// and writes a standard MP4 (copy, no re-encoding), cut at the nearest key frame (~2 s).
// The result plays everywhere, QuickTime and iPhone included.

let mediabunny;
const loadMediabunny = () => (mediabunny ||= import("../vendor/mediabunny.min.mjs"));

/**
 * A sink is where one file's bytes go:
 *   - file: a FileSystemFileHandle (Chrome/Edge): written in place, any size;
 *   - memory: kept in memory, then handed to the browser as a download.
 */
export async function fileSink(handle) {
  const w = await handle.createWritable();
  let written = 0;
  return {
    random: true,
    write: async (data, position) => {
      await w.write({ type: "write", position, data });
      written = Math.max(written, position + data.byteLength);
    },
    finish: async () => { await w.close(); return written; },
    abort: () => w.abort().catch(() => {}),
  };
}

export function memorySink(name, saveBlob) {
  const parts = [];
  let size = 0;
  return {
    random: false,
    write: async (data) => { parts.push(data); size += data.byteLength; },
    finish: async () => { saveBlob(new Blob(parts, { type: "video/mp4" }), name); return size; },
    abort: () => { parts.length = 0; },
  };
}

/** Save one Kick broadcast/clip (a media playlist URL) as MP4. from/to in seconds, null = start/end. */
export async function saveHls({ playlistUrl, from = null, to = null, sink, signal, onProgress }) {
  const mb = await loadMediabunny();
  const input = new mb.Input({
    formats: mb.HLS_FORMATS,
    source: new mb.UrlSource(playlistUrl, { parallelism: 4 }),
    formatOptions: { hls: { offsetTimestampsByDateTime: false } },
  });
  const target = sink.random
    ? new mb.StreamTarget(new WritableStream({ write: (chunk) => sink.write(chunk.data, chunk.position) }), { chunked: true })
    : new mb.BufferTarget();
  // On disk the index goes at the end (no size limit); in memory it goes first, which phones like best.
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: sink.random ? false : "in-memory" }), target });
  const trim = {};
  if (from) trim.start = from;
  if (to != null) trim.end = to;
  const conversion = await mb.Conversion.init({ input, output, trim, copy: { mode: "forced" }, showWarnings: false });
  if (!conversion.isValid) {
    throw new Error("This video can't be turned into an MP4 without re-encoding it.");
  }
  const cancel = () => conversion.cancel();
  signal?.addEventListener("abort", cancel);
  conversion.onProgress = (p) => onProgress?.(p);
  try {
    await conversion.execute();
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
    throw e;
  } finally {
    signal?.removeEventListener("abort", cancel);
    input.dispose?.();
  }
  if (!sink.random) await sink.write(new Uint8Array(target.buffer), 0);
  return sink.finish();
}

/** A TikTok / Instagram / Facebook file through the relay. */
export async function saveRelayed({ href, sink, signal, onProgress }) {
  const r = await fetch(href, { signal });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data.error || `The download failed (${r.status}). Try again.`);
  }
  const total = Number(r.headers.get("Content-Length")) || 0;
  const reader = r.body.getReader();
  let done = 0;
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    await sink.write(value, done);
    done += value.length;
    onProgress?.(total ? done / total : null, done, total);
  }
  return sink.finish();
}
