import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "pipeline"))
from classify import SPORTS, UNKNOWN, offtopic, rate, sport_of
from common import media_id, post_media


def name(t):
    return SPORTS[sport_of(t)]["name"]


class Sports(unittest.TestCase):
    def test_examples(self):
        for title, want in {
            "2025 World Crokinole Championship Finals": "Crokinole",
            "Crokicurl: When curling meet crokinole": "Crokicurl",
            "Fingagolf Open Championship 2026": "Foot Golf and Golf Variants",
            "Robot Kick Boxing": "Robot Combat",
            "Diving Chess Championship 2026": "Diving Chess",
            "Schifferstechen (Water Jousting)": "Water Jousting",
            "Roofball Championship 2024": "Roofball",
        }.items():
            self.assertEqual(name(title), want, title)

    def test_no_match_inside_words(self):
        self.assertEqual(sport_of("Favourite sport unlocked"), UNKNOWN)
        self.assertNotIn("Boat", name("Some championship"))


class Ratings(unittest.TestCase):
    def r(self, t, **k):
        return rate(sport_of(t), [t], **k)[0]

    def test_unknown_is_never_for_kids(self):
        self.assertGreaterEqual(self.r("I have no idea what this is"), 1)

    def test_levels(self):
        self.assertEqual(self.r("Rabbit hopping competition"), 0)
        self.assertEqual(self.r("Power Slap knockout"), 2)
        self.assertEqual(self.r("Topless boxing"), 3)
        self.assertEqual(self.r("Rabbit hopping", nsfw=True), 3)
        self.assertEqual(self.r("Rabbit hopping", age=18), 3)
        self.assertGreaterEqual(self.r("Rubiks cube but every solve is a beer"), 2)

    def test_spam(self):
        self.assertTrue(offtopic("Verified 1xBet Promo Code"))


class Links(unittest.TestCase):
    def test_ids(self):
        for url, want in {
            "https://v.redd.it/cbasncgu43vh1": ("r", "cbasncgu43vh1"),
            "https://youtu.be/dQw4w9WgXcQ?t=4": ("y", "dQw4w9WgXcQ"),
            "https://www.youtube.com/watch?feature=x&v=dQw4w9WgXcQ": ("y", "dQw4w9WgXcQ"),
            "https://vk.com/video-123_456": ("v", "-123_456"),
            "https://vkvideo.ru/video-1_2": ("v", "-1_2"),
            "https://example.com/": None,
        }.items():
            self.assertEqual(media_id(url), want, url)

    def test_selftext_links(self):
        p = {"url": "https://www.reddit.com/r/x", "selftext": "see [this](https://youtu.be/dQw4w9WgXcQ)"}
        self.assertEqual(post_media(p), [("y", "dQw4w9WgXcQ")])


class AuditRules(unittest.TestCase):
    def test_rules_from_the_title_audit(self):
        import classify as c
        r = lambda t: c.rate(c.sport_of(t), [t])[0]
        self.assertEqual(r("Red Bull Flugtag Longest Flights"), 0)
        self.assertGreaterEqual(r("Ultimate Tak Ball championship"), 2)
        self.assertGreaterEqual(r("Airsoft tournament final"), 1)
        self.assertGreaterEqual(r("["), 1)


class Russian(unittest.TestCase):
    def test_word_endings(self):
        import locate
        self.assertTrue(locate.names_it("перетягивание каната", "Чемпионат России по перетягиванию каната 2024"))
        self.assertFalse(locate.names_it("перетягивание каната", "Канатная дорога"))

    def test_card(self):
        import vk_browser
        h = vk_browser.parse({"id": "-1_2", "text": "Кубок\nFHD\n1:02:03\nКубок\nКанал\n58.8 тыс просмотров · 2 года назад"})
        self.assertEqual((h["title"], h["dur"], h["views"]), ("Кубок", 3723, 58800))


class Archive(unittest.TestCase):
    def test_picks_light_copy_of_main_video(self):
        import verify
        f = lambda n, l, s: {"name": n, "length": l, "size": str(s)}
        self.assertEqual(verify.pick_archive([f("a.mp4", "10:00", 900), f("a.ia.mp4", "599.9", 100), f("extra.mp4", "30", 5), f("a.avi", "600", 1)])[0], "a.ia.mp4")
        self.assertIsNone(verify.pick_archive([f("a.avi", "600", 1)]))


class TopUp(unittest.TestCase):
    def test_only_short_sports_are_checked(self):
        import locate
        from collections import Counter
        out = [{"p": "y", "id": f"none{s}_{n:05d}", "sport": s} for s in (0, 1) for n in range(300)]
        pick = locate.top_up(out, Counter({0: locate.ENOUGH, 1: locate.ENOUGH - 30}))
        self.assertEqual(len(pick), 40)
        self.assertTrue(all(i.startswith("none1_") for _, i in pick))


class Input(unittest.TestCase):
    def test_ids_from_other_sites_cannot_leave_the_cache(self):
        from common import valid
        for m in (("a", "../../x"), ("a", ".."), ("p", "host/../../x"), ("p", "a/b?x=1"), ("y", "short"), ("w", "../x"), ("z", "x")):
            self.assertFalse(valid(*m), m)
        for m in (("a", "PSXLongplay521"), ("p", "peertube.example/w-1"), ("v", "-12_34"), ("y", "TXId5D4V8uc"), ("w", "File name (1).webm")):
            self.assertTrue(valid(*m), m)

    def test_only_https_is_opened(self):
        from common import open_https
        with self.assertRaises(ValueError):
            open_https("file:///etc/passwd", 1)


class Headers(unittest.TestCase):
    def test_both_hosts_send_the_same_security_headers(self):
        from common import ROOT
        pages = dict(re.findall(r"^  ([\w-]+): (.+)$", (ROOT / "public/_headers").read_text(), re.M))
        nginx = dict(re.findall(r'add_header ([\w-]+) "([^"]+)" always;', (ROOT / "deploy/nginx.conf").read_text()))
        pages.pop("Strict-Transport-Security")          # the container speaks plain http behind a proxy
        self.assertEqual(pages, nginx)

    def test_only_the_sites_in_the_guide_may_be_framed(self):
        import json
        from build import frame_src
        from common import ROOT
        text = (ROOT / "public/_headers").read_text()
        items = json.loads((ROOT / "public/data/guide.json").read_text())["items"]
        self.assertEqual(re.search(r"frame-src [^;]+", text)[0], frame_src(items))
        self.assertLess(max(map(len, text.splitlines())), 2000)         # Cloudflare Pages drops longer header lines
        player = (ROOT / "public/js/player.js").read_text()
        for host in set(re.findall(r"=> `https://([\w.-]+)/|return `https://([\w.-]+)/", player)):
            self.assertIn("https://" + "".join(host), frame_src(items).split())


class Bilibili(unittest.TestCase):
    def test_length_is_that_of_the_first_part(self):
        import verify
        real = verify.text
        try:
            verify.text = lambda url: '{"code":0,"data":[{"duration":612},{"duration":444}]}'
            self.assertEqual(verify.check_bilibili("BV14Z4y1q7Na"), {"ok": True, "dur": 612})
            verify.text = lambda url: '{"code":-404}'
            self.assertFalse(verify.check_bilibili("BV14Z4y1q7Na")["ok"])
            verify.text = lambda url: '{"code":-412}'
            self.assertRaises(verify.Throttled, verify.check_bilibili, "BV14Z4y1q7Na")
        finally:
            verify.text = real


class Sound(unittest.TestCase):
    def test_hls_build_can_play_separate_sound_tracks(self):
        root = Path(__file__).resolve().parent.parent / "public"
        src = re.search(r'src="(vendor/hls[^"]+)"', (root / "index.html").read_text())[1]
        self.assertNotIn("light", src)          # Reddit keeps sound apart from the picture; the light build ignores it
        self.assertTrue((root / src).exists())


class Throttling(unittest.TestCase):
    def test_blank_reply_is_not_a_verdict(self):
        import verify
        from unittest import mock
        with mock.patch.object(verify.yt_dlp.YoutubeDL, "extract_info", return_value={"title": "", "duration": None}):
            with self.assertRaises(verify.Throttled):
                verify.check_other(("y", "aaaaaaaaaaa"))


if __name__ == "__main__":
    unittest.main()
