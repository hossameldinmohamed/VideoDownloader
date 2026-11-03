import pytest

from fbreels.scraper import _classify, _sanitize_name, parse_duration, parse_views


@pytest.mark.parametrize("text, expected", [
    ("845", 845), ("12K", 12000), ("1.2M", 1200000), ("1,5k", 1500), ("3B", 3000000000),
    ("1,234", 1234), ("", None), ("Reel", None), ("0:15", None),
])
def test_parse_views(text, expected):
    assert parse_views(text) == expected


@pytest.mark.parametrize("raw, expected", [
    ("(2) Facebook", ""), ("Facebook", ""), ("(12) Some Page | Facebook", "Some Page"),
    ("Some Page | Facebook", "Some Page"), ("A/B: page", "A_B_ page"),
])
def test_sanitize_name(raw, expected):
    assert _sanitize_name(raw) == expected


@pytest.mark.parametrize("text,expected", [("4:13", 253), ("1:02:03", 3723), ("0:41", 41), ("12K", None), ("", None)])
def test_parse_duration(text, expected):
    assert parse_duration(text) == expected


@pytest.mark.parametrize("url,tab,expected", [
    ("https://www.facebook.com/NASA", "videos", ("https://www.facebook.com/NASA/videos", "NASA")),
    ("https://www.facebook.com/NASA/reels/", "reels", ("https://www.facebook.com/NASA/reels", "NASA")),
    ("https://www.facebook.com/profile.php?id=123", "videos", ("https://www.facebook.com/123/videos", "123")),
])
def test_classify_picks_the_tab(url, tab, expected):
    assert _classify(url, tab) == expected
