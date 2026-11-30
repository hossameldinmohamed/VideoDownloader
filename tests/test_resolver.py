import pytest

from fbreels.resolver import ResolveError, resolve


@pytest.mark.parametrize(
    "text,platform,kind,url,tab",
    [
        ("https://www.youtube.com/@mkbhd", "youtube", "channel", "https://www.youtube.com/@mkbhd", ""),
        ("youtube.com/@mkbhd/videos", "youtube", "channel", "https://www.youtube.com/@mkbhd", "videos"),
        ("https://www.youtube.com/@NASA/shorts", "youtube", "channel", "https://www.youtube.com/@NASA", "shorts"),
        ("https://m.youtube.com/channel/UC4QobU6STFB0P71PMvOGN5A", "youtube", "channel",
         "https://www.youtube.com/channel/UC4QobU6STFB0P71PMvOGN5A", ""),
        ("https://www.youtube.com/c/Oldname/featured", "youtube", "channel", "https://www.youtube.com/c/Oldname", ""),
        ("https://www.youtube.com/user/legacy", "youtube", "channel", "https://www.youtube.com/user/legacy", ""),
        ("https://youtu.be/jNQXAC9IVRw?t=3", "youtube", "video", "https://www.youtube.com/watch?v=jNQXAC9IVRw", ""),
        ("https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PL123", "youtube", "video",
         "https://www.youtube.com/watch?v=jNQXAC9IVRw", ""),
        ("https://www.youtube.com/shorts/abcdefghijk", "youtube", "video", "https://www.youtube.com/watch?v=abcdefghijk", ""),
        ("https://www.youtube.com/playlist?list=PLxyz", "youtube", "playlist", "https://www.youtube.com/playlist?list=PLxyz", ""),
        ("@veritasium", "youtube", "channel", "https://www.youtube.com/@veritasium", ""),
        ("UC4QobU6STFB0P71PMvOGN5A", "youtube", "channel", "https://www.youtube.com/channel/UC4QobU6STFB0P71PMvOGN5A", ""),
        ("https://www.tiktok.com/@khaby.lame", "tiktok", "channel", "https://www.tiktok.com/@khaby.lame", ""),
        ("tiktok.com/@khaby.lame/video/7697307919943060767?lang=en", "tiktok", "video",
         "https://www.tiktok.com/@khaby.lame/video/7697307919943060767", ""),
        ("https://vm.tiktok.com/ZMabc123/", "tiktok", "video", "https://vm.tiktok.com/ZMabc123/", ""),
        ("https://www.tiktok.com/embed/v2/7697307919943060767", "tiktok", "video",
         "https://www.tiktok.com/share/video/7697307919943060767", ""),
        ("https://m.tiktok.com/v/7697307919943060767.html", "tiktok", "video",
         "https://www.tiktok.com/share/video/7697307919943060767", ""),
        ("https://www.tiktok.com/share/video/7697307919943060767/", "tiktok", "video",
         "https://www.tiktok.com/share/video/7697307919943060767", ""),
        ("https://www.instagram.com/share/reel/BAJxYz12_ab/", "instagram", "video",
         "https://www.instagram.com/share/reel/BAJxYz12_ab/", ""),
        ("https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc", "instagram", "video",
         "https://www.instagram.com/reel/Chunk8-jurw/", ""),
        ("instagram.com/reels/Cop84x6u7CP", "instagram", "video", "https://www.instagram.com/reel/Cop84x6u7CP/", ""),
        ("https://www.instagram.com/natgeo/p/BQ0eAlwhDrw/", "instagram", "video", "https://www.instagram.com/p/BQ0eAlwhDrw/", ""),
        ("https://kick.com/xqc", "kick", "channel", "https://kick.com/xqc", ""),
        ("kick.com/XQC/videos", "kick", "channel", "https://kick.com/xqc", "videos"),
        ("https://www.kick.com/xqc/clips", "kick", "channel", "https://kick.com/xqc", "clips"),
        ("https://kick.com/xqc/videos/01A19E29-F7E8-7227-9F0A-21D915872A88", "kick", "video",
         "https://kick.com/xqc/videos/01a19e29-f7e8-7227-9f0a-21d915872a88", ""),
        ("https://kick.com/xqc/clips/clip_01M64B2EM73ZDKW12FKGZNXER8", "kick", "video",
         "https://kick.com/xqc/clips/clip_01M64B2EM73ZDKW12FKGZNXER8", ""),
        ("https://kick.com/xqc?clip=clip_01M64B2EM73ZDKW12FKGZNXER8", "kick", "video",
         "https://kick.com/xqc/clips/clip_01M64B2EM73ZDKW12FKGZNXER8", ""),
        ("https://www.facebook.com/somepage", "facebook", "page", "https://www.facebook.com/somepage", ""),
        ("facebook.com/somepage/reels", "facebook", "page", "https://www.facebook.com/somepage", ""),
        ("https://www.facebook.com/somepage/videos", "facebook", "page", "https://www.facebook.com/somepage", ""),
        ("https://www.facebook.com/profile.php?id=61591194945375", "facebook", "page",
         "https://www.facebook.com/profile.php?id=61591194945375", ""),
        ("61591194945375", "facebook", "page", "https://www.facebook.com/profile.php?id=61591194945375", ""),
        ("https://www.facebook.com/reel/123456789", "facebook", "video", "https://www.facebook.com/reel/123456789", ""),
        ("https://www.facebook.com/somepage/videos/123456", "facebook", "video",
         "https://www.facebook.com/somepage/videos/123456", ""),
        ("https://fb.watch/abc123/", "facebook", "video", "https://fb.watch/abc123/", ""),
        ("https://www.facebook.com/share/16AN8MhwdSN/?mibextid=wwXIfr", "facebook", "page",
         "https://www.facebook.com/share/16AN8MhwdSN/?mibextid=wwXIfr", ""),
    ],
)
def test_resolve(text, platform, kind, url, tab):
    t = resolve(text)
    assert (t.platform, t.kind, t.url, t.tab) == (platform, kind, url, tab)


def test_bare_name_is_ambiguous_until_platform_chosen():
    with pytest.raises(ResolveError) as e:
        resolve("somename")
    assert e.value.ambiguous
    assert resolve("somename", "youtube").url == "https://www.youtube.com/@somename"
    assert resolve("somename", "facebook").url == "https://www.facebook.com/somename"
    assert resolve("@somename", "facebook").url == "https://www.facebook.com/somename"


@pytest.mark.parametrize("text", ["", "   ", "https://vimeo.com/123", "https://www.youtube.com/feed/trending", "hello world!"])
def test_rejects_unsupported(text):
    with pytest.raises(ResolveError):
        resolve(text)


@pytest.mark.parametrize("text,playlist", [
    ("https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PLabc123", "PLabc123"),
    ("https://youtu.be/jNQXAC9IVRw?list=PLabc123", "PLabc123"),
    ("https://www.youtube.com/watch?v=jNQXAC9IVRw&list=RDjNQXAC9IVRw", ""),  # auto Mix: endless, skip
    ("https://www.youtube.com/watch?v=jNQXAC9IVRw&list=WL", ""),              # Watch later: private
    ("https://www.youtube.com/watch?v=jNQXAC9IVRw", ""),
])
def test_video_links_remember_their_playlist(text, playlist):
    t = resolve(text)
    assert t.kind == "video" and t.playlist == playlist


def test_bare_name_with_kick_selected():
    t = resolve("@xqc", "kick")
    assert (t.platform, t.kind, t.url) == ("kick", "channel", "https://kick.com/xqc")


def test_kick_non_channel_pages_are_rejected():
    with pytest.raises(ResolveError):
        resolve("https://kick.com/categories/just-chatting")


def test_bare_name_with_tiktok_selected():
    t = resolve("khaby.lame", "tiktok")
    assert (t.platform, t.kind, t.url) == ("tiktok", "channel", "https://www.tiktok.com/@khaby.lame")


@pytest.mark.parametrize("text,platform", [("https://www.instagram.com/natgeo/", "auto"), ("natgeo", "instagram")])
def test_instagram_profiles_explain_the_login_wall(text, platform):
    with pytest.raises(ResolveError, match="single reel or post"):
        resolve(text, platform)


def test_tiktok_photo_posts_are_explained():
    with pytest.raises(ResolveError, match="photo slideshow"):
        resolve("https://www.tiktok.com/@someone/photo/7697307919943060767")
