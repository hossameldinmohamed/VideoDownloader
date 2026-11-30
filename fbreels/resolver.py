"""Turn whatever the user typed — a full link, an @handle, a page name, a
channel/profile id — into a concrete (platform, kind, url) target."""

import re
from dataclasses import asdict, dataclass
from urllib.parse import parse_qs, urlparse

YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be"}
TIKTOK_HOSTS = {"tiktok.com", "www.tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"}
INSTAGRAM_HOSTS = {"instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am", "www.instagr.am"}
KICK_HOSTS = {"kick.com", "www.kick.com", "m.kick.com"}
FACEBOOK_HOSTS = {"facebook.com", "www.facebook.com", "m.facebook.com", "web.facebook.com", "fb.com", "www.fb.com", "fb.watch"}

YT_CHANNEL_ID_RE = re.compile(r"^UC[\w-]{22}$")
YT_CHANNEL_PATH_RE = re.compile(r"^/(@[^/]+|channel/[^/]+|c/[^/]+|user/[^/]+)(?:/([^/]+))?/?$")
YT_SINGLE_PATH_RE = re.compile(r"^/(shorts|live|embed|v)/([\w-]{11})")
YT_TABS = {"videos", "shorts", "streams"}

FB_SINGLE_PATH_RE = re.compile(r"^/(reel/|videos/|watch|story\.php|photo\.php|[^/]+/videos/\d|[^/]+/posts/)")

KICK_VOD_PATH_RE = re.compile(r"^/([\w-]+)/videos/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})/?$", re.I)
KICK_CLIP_PATH_RE = re.compile(r"^/([\w-]+)/clips/(clip_[\w-]+)/?$")
KICK_CHANNEL_PATH_RE = re.compile(r"^/([\w-]+)(?:/(videos|clips|about))?/?$")
KICK_RESERVED = {"video", "videos", "categories", "category", "search", "auth", "browse", "following", "dashboard"}
KICK_TABS = {"videos", "clips"}

TIKTOK_VIDEO_PATH_RE = re.compile(r"^/@([\w.-]+)/video/(\d+)")
# Embeds, share pages and old mobile links carry only the video id.
TIKTOK_ID_ONLY_PATH_RE = re.compile(r"^/(?:embed(?:/v\d)?|share/video|v)/(\d+)(?:\.html)?/?$")
TIKTOK_PHOTO_PATH_RE = re.compile(r"^/@[\w.-]+/photo/\d+")
TIKTOK_USER_PATH_RE = re.compile(r"^/@([\w.-]+)/?$")
INSTAGRAM_POST_PATH_RE = re.compile(r"^/(?:(?!share/)[\w.]+/)?(p|reels?|tv)/([\w-]+)")
# instagram.com/share/reel/<token>: the token isn't the post's code, the link
# redirects to the real post.
INSTAGRAM_SHARE_PATH_RE = re.compile(r"^/share/(?:(?:p|reels?|tv)/)?[\w-]+/?$")
INSTAGRAM_PROFILE_HINT = ("Instagram only lists a profile's posts to logged-in users, so paste the link "
                          "of a single reel or post instead (Share → Copy link).")

HANDLE_RE = re.compile(r"^@?[\w.\-]{2,100}$", re.UNICODE)


class ResolveError(ValueError):
    def __init__(self, message: str, ambiguous: bool = False):
        super().__init__(message)
        self.ambiguous = ambiguous


@dataclass
class Target:
    platform: str  # "youtube" | "facebook" | "kick" | "tiktok" | "instagram"
    kind: str      # "channel" | "playlist" | "video" | "page"
    url: str
    label: str     # human readable, e.g. "@mkbhd" or "YouTube video"
    tab: str = ""  # youtube channel tab explicitly present in the URL
    playlist: str = ""  # a video link that also names a playlist (watch?v=…&list=…)

    def to_dict(self):
        return asdict(self)


def _with_scheme(text: str) -> str:
    return text if re.match(r"^https?://", text, re.I) else "https://" + text


def _host(url: str) -> str:
    return (urlparse(url).hostname or "").lower()


def _looks_like_url(text: str) -> bool:
    return "/" in text or bool(re.search(r"\.(com|be|watch)\b", text, re.I))


def _real_playlist(query) -> str:
    """Playlist id from ?list=, ignoring auto-generated Mixes (RD…) and the
    private Watch later / Liked lists, which can't be listed without login."""
    pid = (query.get("list") or [""])[0]
    return "" if not pid or pid.startswith("RD") or pid in ("WL", "LL") else pid


def _resolve_youtube_url(url: str) -> Target:
    parsed = urlparse(url)
    host = _host(url)
    path = parsed.path or "/"
    query = parse_qs(parsed.query)

    if host.endswith("youtu.be"):
        vid = path.strip("/").split("/")[0]
        if not vid:
            raise ResolveError("That youtu.be link has no video id in it.")
        return Target("youtube", "video", f"https://www.youtube.com/watch?v={vid}", "YouTube video",
                      playlist=_real_playlist(query))

    if path.rstrip("/") == "/watch" and query.get("v"):
        # A watch link that's part of a playlist still means "this video", but
        # remember the playlist so the app can offer to open all of it.
        return Target("youtube", "video", f"https://www.youtube.com/watch?v={query['v'][0]}", "YouTube video",
                      playlist=_real_playlist(query))

    if path.rstrip("/") == "/playlist" and query.get("list"):
        return Target("youtube", "playlist", f"https://www.youtube.com/playlist?list={query['list'][0]}", "YouTube playlist")

    m = YT_SINGLE_PATH_RE.match(path)
    if m:
        return Target("youtube", "video", f"https://www.youtube.com/watch?v={m.group(2)}", "YouTube video")

    m = YT_CHANNEL_PATH_RE.match(path)
    if m:
        base = f"https://www.youtube.com/{m.group(1)}"
        tab = (m.group(2) or "").lower()
        label = m.group(1) if m.group(1).startswith("@") else m.group(1).split("/", 1)[1]
        return Target("youtube", "channel", base, label, tab if tab in YT_TABS else "")

    raise ResolveError("That YouTube link isn't a channel, playlist or video.")


def _resolve_facebook_url(url: str) -> Target:
    parsed = urlparse(url)
    host = _host(url)
    path = parsed.path or "/"

    if host == "fb.watch" or FB_SINGLE_PATH_RE.match(path):
        return Target("facebook", "video", url, "Facebook video")
    if path.startswith("/share/"):
        # Share links can point at a page or a single reel; the scanner
        # follows the redirect and decides.
        return Target("facebook", "page", url, "Facebook share link")
    if path.rstrip("/").endswith("profile.php"):
        pid = parse_qs(parsed.query).get("id", [None])[0]
        if not pid:
            raise ResolveError("That profile.php link has no id in it.")
        return Target("facebook", "page", f"https://www.facebook.com/profile.php?id={pid}", pid)

    segment = path.strip("/").split("/")[0]
    if not segment:
        raise ResolveError("That Facebook link doesn't point to a page.")
    return Target("facebook", "page", f"https://www.facebook.com/{segment}", segment)


def _kick_channel(slug: str, tab: str = "") -> Target:
    return Target("kick", "channel", f"https://kick.com/{slug.lower()}", slug, tab)


def _resolve_kick_url(url: str) -> Target:
    parsed = urlparse(url)
    path = parsed.path or "/"
    clip = (parse_qs(parsed.query).get("clip") or [""])[0]

    m = KICK_VOD_PATH_RE.match(path)
    if m:
        return Target("kick", "video", f"https://kick.com/{m.group(1).lower()}/videos/{m.group(2).lower()}", "Kick video")
    m = KICK_CLIP_PATH_RE.match(path)
    if m or clip.startswith("clip_"):
        slug = (m.group(1) if m else path.strip("/").split("/")[0]).lower()
        return Target("kick", "video", f"https://kick.com/{slug}/clips/{m.group(2) if m else clip}", "Kick clip")
    m = KICK_CHANNEL_PATH_RE.match(path)
    if m and m.group(1).lower() not in KICK_RESERVED:
        return _kick_channel(m.group(1), "" if m.group(2) == "about" else (m.group(2) or ""))
    raise ResolveError("That Kick link isn't a channel, past broadcast or clip.")


def _resolve_tiktok_url(url: str) -> Target:
    host = _host(url)
    path = urlparse(url).path or "/"
    if host in ("vm.tiktok.com", "vt.tiktok.com") or path.startswith("/t/"):
        return Target("tiktok", "video", url, "TikTok video")  # short share link: yt-dlp follows it
    m = TIKTOK_VIDEO_PATH_RE.match(path)
    if m:
        return Target("tiktok", "video", f"https://www.tiktok.com/@{m.group(1)}/video/{m.group(2)}", "TikTok video")
    m = TIKTOK_ID_ONLY_PATH_RE.match(path)
    if m:
        return Target("tiktok", "video", f"https://www.tiktok.com/share/video/{m.group(1)}", "TikTok video")
    if TIKTOK_PHOTO_PATH_RE.match(path):
        raise ResolveError("That TikTok post is a photo slideshow, not a video.")
    m = TIKTOK_USER_PATH_RE.match(path)
    if m:
        return Target("tiktok", "channel", f"https://www.tiktok.com/@{m.group(1)}", f"@{m.group(1)}")
    raise ResolveError("That TikTok link isn't a profile or a video.")


def _resolve_instagram_url(url: str) -> Target:
    path = urlparse(url).path or "/"
    if INSTAGRAM_SHARE_PATH_RE.match(path):
        return Target("instagram", "video", f"https://www.instagram.com{path}", "Instagram video")
    m = INSTAGRAM_POST_PATH_RE.match(path)
    if m:
        kind = "reel" if m.group(1).startswith("reel") else m.group(1)
        return Target("instagram", "video", f"https://www.instagram.com/{kind}/{m.group(2)}/", "Instagram video")
    raise ResolveError(INSTAGRAM_PROFILE_HINT)


def resolve(text: str, platform: str = "auto") -> Target:
    """platform is "auto", "youtube", "facebook", "kick", "tiktok" or "instagram"."""
    text = (text or "").strip().strip("<>").strip()
    if not text:
        raise ResolveError("Paste a link, @handle or page name.")

    if _looks_like_url(text):
        url = _with_scheme(text)
        host = _host(url)
        if host in YOUTUBE_HOSTS:
            return _resolve_youtube_url(url)
        if host in FACEBOOK_HOSTS:
            return _resolve_facebook_url(url)
        if host in KICK_HOSTS:
            return _resolve_kick_url(url)
        if host in TIKTOK_HOSTS:
            return _resolve_tiktok_url(url)
        if host in INSTAGRAM_HOSTS:
            return _resolve_instagram_url(url)
        raise ResolveError("Only YouTube, Facebook, Kick, TikTok and Instagram links are supported.")

    if YT_CHANNEL_ID_RE.match(text) and platform in ("auto", "youtube"):
        return Target("youtube", "channel", f"https://www.youtube.com/channel/{text}", text)

    if text.isdigit() and platform in ("auto", "facebook"):
        return Target("facebook", "page", f"https://www.facebook.com/profile.php?id={text}", text)

    if not HANDLE_RE.match(text):
        raise ResolveError("That doesn't look like a link, @handle or page name.")

    name = text.lstrip("@")
    if platform == "youtube" or (platform == "auto" and text.startswith("@")):
        return Target("youtube", "channel", f"https://www.youtube.com/@{name}", f"@{name}")
    if platform == "facebook":
        return Target("facebook", "page", f"https://www.facebook.com/{name}", name)
    if platform == "kick":
        if not re.fullmatch(r"[\w-]+", name):
            raise ResolveError("Kick channel names only have letters, numbers, - and _.")
        return _kick_channel(name)
    if platform == "tiktok":
        return Target("tiktok", "channel", f"https://www.tiktok.com/@{name}", f"@{name}")
    if platform == "instagram":
        raise ResolveError(INSTAGRAM_PROFILE_HINT)

    raise ResolveError(f"Where is “{name}”: YouTube, Facebook, Kick or TikTok? Pick one.", ambiguous=True)
