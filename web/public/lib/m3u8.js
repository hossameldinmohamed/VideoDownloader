// Reads the qualities out of a Kick master playlist (mediabunny reads the rest).

function attrs(line) {
  const out = {};
  for (const m of line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) out[m[1]] = m[2].replace(/^"|"$/g, "");
  return out;
}

/** Variants of a master playlist, best first. */
export function parseMaster(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue;
    const a = attrs(lines[i].slice(18));
    const uri = lines.slice(i + 1).find((l) => l && !l.startsWith("#"));
    if (!uri) continue;
    const [width, height] = (a.RESOLUTION || "x").split("x").map(Number);
    const fps = Math.round(Number(a["FRAME-RATE"]) || 0);
    variants.push({
      url: new URL(uri, baseUrl).href,
      width: width || null,
      height: height || null,
      fps: fps || null,
      bandwidth: Number(a.BANDWIDTH) || 0,
      label: height ? `${height}p${fps > 30 ? fps : ""}` : "Source",
    });
  }
  return variants.sort((x, y) => (y.height || 0) - (x.height || 0) || y.bandwidth - x.bandwidth);
}

export function isMaster(text) {
  return text.includes("#EXT-X-STREAM-INF");
}
