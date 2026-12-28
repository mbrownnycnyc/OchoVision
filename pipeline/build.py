"""Step 4: merge posts, verdicts and located footage into public/data/guide.json."""
import html
import re
import time
from collections import Counter

import verify
from classify import CAT_IDS, CATS, SPORTS, UNKNOWN, offtopic, rate, sport_of
from common import ROOT, load, media_id, post_media, save, valid

# Where FRAMES in public/js/player.js and YouTube's script load their players from. PeerTube has many hosts; those come from the guide.
PLAYERS = ["www.youtube.com", "vkvideo.ru", "geo.dailymotion.com", "player.vimeo.com", "streamable.com", "archive.org",
           "player.bilibili.com", "embed.nicovideo.jp", "rutube.ru"]


def frame_src(items):
    """The Content Security Policy rule that lets the page embed the players it needs and no other site."""
    return " ".join(["frame-src"] + [f"https://{h}" for h in PLAYERS + sorted({x["v"].split("/")[0] for x in items if x["p"] == "p"})])


def allow_frames(items):
    for name in ("public/_headers", "deploy/nginx.conf"):
        f = ROOT / name
        text, n = re.subn(r"frame-src [^;]+", frame_src(items), f.read_text())
        if n != 1:
            raise SystemExit(f"{name}: expected one frame-src rule, found {n}")
        f.write_text(text)


CHANNELS = [
    # number, call sign, name, rule
    (2, "OCHO JR", "Kids and family", {"maxRating": 0}),
    (3, "BRUISE", "Combat and blades", {"cats": ["combat", "medieval"]}),
    (4, "GOAL", "Ball, stick and goal", {"cats": ["ball"]}),
    (5, "MOTOR", "Motors and mayhem", {"cats": ["motor"]}),
    (6, "SPLASH", "Water and boats", {"cats": ["water"]}),
    (7, "FROST", "Snow and ice", {"cats": ["winter"]}),
    (8, "THE OCHO", "If it is almost a sport", {}),
    (9, "ZOO", "Animal kingdom", {"cats": ["animal"]}),
    (10, "AIR", "Flips, wheels and air", {"cats": ["air"]}),
    (11, "HEAVE", "Strength and tradition", {"cats": ["strength", "folk"]}),
    (12, "DASH", "Races and obstacles", {"cats": ["race"]}),
    (13, "STEADY", "Skill and precision", {"cats": ["skill"]}),
    (14, "BRAIN", "Tabletop and esports", {"cats": ["games"]}),
    (15, "SHOP", "Work and trades", {"cats": ["trade"]}),
    (16, "GRUB", "Food and drink", {"cats": ["food"]}),
    (17, "BOTS", "Robots, RC and marbles", {"cats": ["robot"]}),
    (18, "SHED", "Backyard nonsense", {"cats": ["goof"]}),
    (19, "???", "Uncharted sports", {"cats": ["mixed"]}),
    (20, "BEST", "Top of r/theocho", {"minScore": 500}),
    (21, "EVENT", "Full events, no cuts", {"minLen": 1200}),
    (22, "VAULT", "Before 2020", {"before": 2020}),
    (23, "QUICK", "Under a minute", {"maxLen": 60}),
]
JUNK = re.compile(r"\s*(\(?x-?post(ed)?( from)?[^)]*\)?|\[(oc|xpost|x-post)\]|#\w+)\s*", re.I)


# Sources whose player does not work, tested in the app. Odysee's never starts on its own. Dailymotion's
# answered 403 to our address on 2026-12-27; take "d" out once https://geo.dailymotion.com/player.html loads.
OFF_AIR = {"o", "d"}
SKIP = set((ROOT / "data/skip-subjects.txt").read_text().splitlines())


def clean(t):
    t = JUNK.sub(" ", html.unescape(t or ""))
    t = "".join(c for c in t if c.isprintable() and not 0xE000 <= ord(c) <= 0xF8FF)
    return " ".join(t.split())[:140].strip()


def main():
    posts = load("data/raw/posts.json")
    over = load("data/overrides.json", {})
    items, seen, why = [], set(), Counter()

    def add(key, m, title, own, sport, rating, reason, dur, date, score, located):
        if not valid(*m):
            why["odd id"] += 1
            return
        o = over.get(key) or over.get(m[1]) or {}
        if o.get("hide"):
            why["hidden by override"] += 1
            return
        if "sport" in o:
            sport = next(i for i, s in enumerate(SPORTS) if s["name"] == o["sport"])
        if "rating" in o:
            rating, reason = o["rating"], o.get("why", "set by hand")
        items.append({"i": key, "t": next((t for t in (clean(title), clean(own)) if re.search(r"\w{2}", t)), SPORTS[sport]["name"]), "s": sport, "p": m[0], "v": m[1],
                      "d": dur, "y": int(date[:4]), "m": date, "r": rating, "w": reason, "u": score, **({"l": 1} if located else {}),
                      **({"f": (verify.known(m) or {}).get("file")} if m[0] == "a" else {}),
                      **({"q": 1} if (verify.known(m) or {}).get("audio") is False else {}),
                      **({"h": 1} if m[0] == "y" and verify.known(m).get("short") else {})})

    # newest first would keep the latest repost; oldest first credits the original poster
    for p in sorted(posts, key=lambda p: float(p["created_utc"])):
        if p.get("removed_by_category") or re.match(r"\[ ?(deleted|removed)", p["title"], re.I):
            why["removed or deleted post"] += 1
            continue
        if offtopic(p["title"]):
            why["off topic"] += 1
            continue
        media = post_media(p)
        if not media:
            why["no video link"] += 1
            continue
        good = [(m, v) for m, v in ((m, verify.known(m)) for m in media if m[0] not in OFF_AIR) if v and v["ok"] and not verify.needs_short_check(m, v)]
        if not good:
            why["dead link"] += 1
            continue
        m, v = good[0]
        if m in seen:
            why["repost"] += 1
            continue
        if not 4 <= v["dur"] <= 6 * 3600:
            why["length out of range"] += 1
            continue
        seen.add(m)
        own = v.get("title") or ""
        sport = sport_of(p["title"], own)
        r, reason = rate(sport, [p["title"], own], p["over_18"], v.get("age", 0))
        date = time.strftime("%Y-%m-%d", time.gmtime(float(p["created_utc"])))
        add(p["id"], m, p["title"], own, sport, r, reason, v["dur"], date, p["score"] or 0, False)

    posted = len(items)
    for h in load("data/raw/located.json", []):
        m = (h["p"], h["id"])
        if h["p"] in OFF_AIR or h.get("subject") in SKIP:
            continue
        if m in seen:
            continue
        seen.add(m)
        v = (verify.known(m) or {}) if h["p"] in "yab" else {}
        if h["p"] in "yab" and (not v.get("ok") or verify.needs_short_check(m, v)):
            continue
        r, reason = rate(h["sport"], [h["title"]], False, v.get("age", 0))
        if r == 0 and (h["via"] == "native" or h["p"] in "pv"):     # titles we cannot read, or sites with little moderation
            r, reason = 1, "from a source we cannot vouch for"
        d = v.get("date") or ""
        date = f"{d[:4]}-{d[4:6]}-{d[6:]}" if d else time.strftime("%Y-%m-%d", time.gmtime(h["ts"])) if h.get("ts") else h.get("date") or ""
        if not re.match(r"(19|20)\d\d-", date):
            continue
        title = f"{SPORTS[h['sport']]['name']}: {h['title']}" if h["via"] == "native" else h["title"]
        add(f"x{h['p']}{h['id']}", m, title, "", h["sport"], r, reason, v.get("dur") or h["dur"], date, 0, True)

    for line in (ROOT / "data/extra-links.txt").read_text().splitlines():
        url, _, title = line.strip().partition(" ")
        m = media_id(url) if not url.startswith("#") else None
        v = verify.known(m) if m else None
        if not v or not v["ok"] or m in seen:
            continue
        seen.add(m)
        own, d = v.get("title") or "", v.get("date") or time.strftime("%Y%m%d")
        sport = sport_of(title, own)
        r, reason = rate(sport, [title, own], False, v.get("age", 0))
        add(f"x{m[0]}{m[1]}", m, title, own, sport, r, reason, v["dur"], f"{d[:4]}-{d[4:6]}-{d[6:]}", 0, True)

    # keep only sports in use, renumbered by name
    used = sorted({x["s"] for x in items}, key=lambda i: SPORTS[i]["name"])
    index = {s: n for n, s in enumerate(used)}
    for x in items:
        x["s"] = index[x["s"]]
    cat = {c: n for n, c in enumerate(CAT_IDS)}
    channels = [{"num": n, "call": c, "name": t, "q": {**q, **({"cats": [cat[x] for x in q["cats"]]} if "cats" in q else {})}}
                for n, c, t, q in CHANNELS]
    items.sort(key=lambda x: x["m"], reverse=True)
    guide = {"built": time.strftime("%Y-%m-%d"), "from": min(x["y"] for x in items), "to": max(x["y"] for x in items),
             "cats": [{"name": v} for v in CATS.values()],
             "sports": [{"n": SPORTS[s]["name"], "c": cat[SPORTS[s]["cat"]]} for s in used],
             "channels": channels, "items": items}
    save("public/data/guide.json", guide, separators=(",", ":"))
    allow_frames(items)

    years = Counter(x["y"] for x in items if "l" not in x)
    known = sum(1 for x in items if SPORTS[used[x["s"]]] is not SPORTS[UNKNOWN])
    report = {
        "built": guide["built"], "posts_read": len(posts), "videos": len(items), "posted_to_theocho": posted,
        "found_elsewhere": len(items) - posted, "youtube_shorts_for_reels": sum(1 for x in items if "h" in x), "sports": len(used), "sport_recognised_pct": round(100 * known / len(items), 1),
        "ratings": {("TV-G", "TV-PG", "TV-14", "TV-MA")[r]: n for r, n in sorted(Counter(x["r"] for x in items).items())},
        "sources": dict(Counter(x["p"] for x in items)), "posted_by_year": dict(sorted(years.items())), "left_out": dict(why.most_common()),
        "oldest_post": time.strftime("%Y-%m-%d", time.gmtime(float(posts[0]["created_utc"]))),
        "newest_post": time.strftime("%Y-%m-%d", time.gmtime(float(posts[-1]["created_utc"]))),
    }
    save("data/report.json", report, indent=2)
    size = (ROOT / "public/data/guide.json").stat().st_size
    print("\n".join(f"{k}: {v}" for k, v in report.items()))
    print(f"build OK: {len(items)} videos, {len(used)} sports, {size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
