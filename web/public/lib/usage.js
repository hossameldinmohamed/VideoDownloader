// Tells Vidstash's Worker what happened, for the owner's statistics: finding a video and saving it, per
// site, with a short reason code when it failed. Never the link, the video, its title or the error text.
// Best effort: a blocked or failed report changes nothing for the visitor.

/** A failure as one of a few codes (the Worker accepts only these; see src/visits.js REASONS). */
export function reasonOf(error, status = error?.status) {
  const kind = error?.constructor?.name;
  const m = String(error?.message ?? "");
  if (/desktop app|instagram blocks/i.test(m)) return "desktop-only";
  if (status === 429 || /limiting|too many requests/i.test(m)) return "busy";
  if (/too big/i.test(m)) return "too-big";
  if (/login|private|age-restricted/i.test(m)) return "private";
  if (status === 404 || /couldn't find|doesn't exist|deleted/i.test(m)) return "not-found";
  if (kind === "LinkError" || /doesn't look like a link|leads somewhere other|doesn't lead to|not a \w+ link|redirects too many|isn't a valid link/i.test(m)) return "bad-link";
  if (/photo|slideshow/i.test(m)) return "not-video";
  if ((kind === "TypeError" && /fetch|network|load failed/i.test(m)) || /couldn't reach|check your connection/i.test(m)) return "network";
  if (status >= 500 || /answered with an error|refused|couldn't read|didn't send|didn't include|didn't answer|went wrong reaching/i.test(m)) return "site";
  return "other";
}

/** step: find | save; platform: kick | tiktok | facebook | instagram | unknown; outcome: ok | failed | cancelled. */
export function report(step, platform, outcome, reason = null) {
  try {
    const body = JSON.stringify({ step, platform: platform || "unknown", outcome, ...(outcome === "failed" ? { reason: reason || "other" } : {}) });
    fetch("/api/event", { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(() => {});
  } catch {
    // Never let statistics get in the way.
  }
}
