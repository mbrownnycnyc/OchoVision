"""Step 3: find footage beyond the original posts.

  a) For every recognised sport: search YouTube, Dailymotion and the Internet Archive,
     PeerTube and Wikimedia Commons; Bilibili and Niconico by native name; VK with VK_TOKEN.
  b) For every post that names something specific ("Cargo Bike Polo"): search for more of exactly
     that. This also replaces posts whose own link has died.

The matching rule follows the mix archives: a result only counts when its own title is
recognised as the same sport (a), or names the same subject (b). A subject whose sport we do not
recognise must also look like a contest, which keeps out films and songs with similar names.
Search replies are cached in data/raw/search/; every accepted video is then verified.
Output: data/raw/located.json
"""
import argparse
import hashlib
import html
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor

from collections import Counter

import yt_dlp
import verify
from classify import SPORTS, UNKNOWN, offtopic, rate, sport_of
from common import RAW, ROOT, UA, load, norm, open_https, post_media, save

PER_SPORT = {"y": 15, "d": 4, "a": 8, "v": 20, "p": 10, "w": 6, "b": 20, "n": 15}
PER_SUBJECT = 10
HAVE = Counter()        # filled in main()
ENOUGH = 100            # videos per sport; YouTube finds are only checked for sports that have fewer


def on_air():
    """Videos per sport in the guide as last built."""
    return Counter(x["s"] for x in (load("public/data/guide.json") or {"items": []})["items"])


def top_up(out, have):
    """The YouTube finds worth checking: enough for each sport to reach ENOUGH, with a third extra for the ones that fail."""
    room = {s: (ENOUGH - have[s]) * 4 // 3 for s in range(len(SPORTS) - 1) if have[s] < ENOUGH}
    pick = []
    for h in out:
        m = (h["p"], h["id"])
        if h["p"] == "y" and room.get(h["sport"], 0) > 0 and not verify.known(m):
            room[h["sport"]] -= 1
            pick.append(m)
    return pick


STOP = set("the a an and or of in on at to for with from this that is are was it its i my we you your he she they his her "
           "world championship championships champion competition contest final finals sport sports game games race racing "
           "best full video new first ever day vs highlights official match who what how when why where one two just people "
           "guy guys man men women woman kids very really look looks like now live old year years time annual national".split())


def read_native():
    out = {}
    for line in (ROOT / "pipeline/native.txt").read_text().splitlines():
        if line.strip() and not line.startswith("#"):
            name, *terms = [x.strip() for x in line.split("|")]
            assert any(s["name"] == name for s in SPORTS), f"native.txt: unknown sport {name}"
            out[name] = tuple(None if t == "-" else t for t in terms)
    return out


NATIVE = read_native()

# Outside YouTube, search ranking is weak, so the title must also speak of a competition.
COMPETE = re.compile(r"\b(champion\w*|tournament|match|matches|league|cup|contest|competition|finals?|semi ?finals?|world record|"
                     r"olympics?|festival|grand prix|trials|nationals|race|races|racing|regatta|derby|open 20\d\d)\b")
NATIVE_OK = re.compile("比赛|锦标赛|决赛|世界杯|冠军|联赛|公开赛|大赛|运动会|挑战赛|大会|選手権|決勝|優勝|世界一|カップ|試合|全国|全日本|チャンピオン|コンテスト|レース|比武|大比拼|争霸赛|邀请赛|"
                       "чемпион|турнир|финал|кубок|соревнован|первенств|состязан|матч|гонк|забег|фестивал|бои\\b|бой\\b|рекорд", re.I)
NATIVE_NO = re.compile("植物|僵尸|崩铁|原神|斗蛐蛐.*(阵营|队伍)|bgm|ジョジョ|初音|ミク|艦これ|ウマ娘|【cm】|アイマス|東方|歌曲|歌单|小曲|教学|教程|vlog|剧情|综艺|家族|游戏|规则|动画|实况|切片|动漫|意义|讲解|广播|"
                       "実況|rta|biim|mmd|mugen|trpg|ゆっくり|初見|縛り|切り抜き|アニメ|歌ってみた|猫|単体|クトゥルフ|東方|mgs|ホモ|淫夢|ゲーム|ポケモン|"
                       "\\bgta\\b|hill climb racing|blues rock|ragdoll|roblox|роблокс|minecraft|майнкрафт|beamng|геймпле|мульт|кавер|cover|серия №|тест на|влог|симулятор|клип\\b|military|украин|донбас|росгварди|мвд\\b|военн|\\bсво\\b|флот|арми[яи]\\b|фронт|распаковка|купить|как правильно|игра\\b|прохождение|обзор|фильм|сериал|песня", re.I)


PACE = {"d": 2.0, "a": 0.3, "w": 1.5, "n": 1.0, "b": 2.0, "p": 0.5}     # seconds between calls to the smaller or stricter sites
LOCKS = {k: threading.Lock() for k in PACE}
REFUSED = Counter()


def paced(kind, fn, query):
    if kind not in PACE:
        return fn(query)
    with LOCKS[kind]:
        if REFUSED[kind] >= 5:
            raise RuntimeError("skipped, the site is refusing requests")
        time.sleep(PACE[kind])
        try:
            r = fn(query)
            REFUSED[kind] = 0
            return r
        except urllib.error.HTTPError as e:
            if e.code in (403, 412, 429):
                REFUSED[kind] += 1
            raise


def cache_path(kind, query):
    # A short file name, not a security measure.
    return RAW / "search" / f"{kind}-{hashlib.sha1(query.encode(), usedforsecurity=False).hexdigest()[:16]}.json"  # nosemgrep: insecure-hash-algorithm-sha1


def names_it(term, title):
    """The title contains the native name; Russian words may carry another ending."""
    title = title.lower()
    if not re.search("[а-я]", term):
        return term.lower() in title
    return all(re.search(rf"\b{re.escape(w[:max(3, len(w) - 2)] if len(w) > 4 else w)}", title) for w in term.lower().split())


def cached(kind, query, fn, ask=True):
    f = cache_path(kind, query)
    if f.exists():
        return json.loads(f.read_text())["hits"]
    if not ask:
        return []
    try:
        hits = paced(kind, fn, query)
    except Exception as e:
        print(f"  ? {kind} '{query}': {str(e)[:120]}", flush=True)
        return []
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps({"q": query, "hits": hits}))
    return hits


def getj(url):
    return json.load(open_https(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=40))


def youtube(q):
    with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "extract_flat": True, "socket_timeout": 30}) as y:
        r = y.extract_info(f"ytsearch25:{q}", download=False)
    return [{"p": "y", "id": e["id"], "title": e.get("title") or "", "dur": int(e.get("duration") or 0), "views": e.get("view_count") or 0,
             "by": e.get("channel")} for e in r["entries"] if e and len(e["id"]) == 11]


def dailymotion(q):
    u = "https://api.dailymotion.com/videos?" + urllib.parse.urlencode(
        {"search": q, "fields": "id,title,duration,allow_embed,explicit,created_time,views_total,owner.screenname", "limit": 20})
    return [{"p": "d", "id": e["id"], "title": e["title"], "dur": e["duration"], "views": e.get("views_total") or 0, "by": e.get("owner.screenname"),
             "ts": e["created_time"]} for e in getj(u)["list"] if e["allow_embed"] and not e["explicit"]]


def archive(q):
    u = "https://archive.org/advancedsearch.php?" + urllib.parse.urlencode(
        {"q": f'title:({q}) AND mediatype:movies', "fl[]": "identifier,title", "rows": 30, "output": "json", "sort[]": "downloads desc"})
    out = []
    docs = [d for d in getj(u)["response"]["docs"] if COMPETE.search(norm(str(d.get("title") or "")))]
    for d in docs[:3]:                          # each length needs its own request
        m = getj(f"https://archive.org/metadata/{urllib.parse.quote(d['identifier'])}")
        length = 0
        for f in m.get("files", []):
            v = str(f.get("length") or 0)
            if f.get("name", "").lower().endswith((".mp4", ".ogv", ".m4v")):
                parts = [float(x) for x in v.split(":")] if re.fullmatch(r"[\d:.]+", v) else [0]
                length = max(length, int(sum(x * 60 ** i for i, x in enumerate(reversed(parts)))))
        md = m.get("metadata", {})
        t = md.get("title") or ""
        out.append({"p": "a", "id": d["identifier"], "title": t if isinstance(t, str) else t[0], "dur": length, "views": 0,
                    "by": "Internet Archive", "date": str(md.get("date") or md.get("publicdate") or "")[:10]})
    return out


def peertube(q):
    u = "https://sepiasearch.org/api/v1/search/videos?" + urllib.parse.urlencode({"search": q, "count": 20, "nsfw": "false"})
    return [{"p": "p", "id": re.sub(r"^https://([^/]+)/videos/embed/", r"\1/", e["embedUrl"]),
             "title": e["name"], "dur": e["duration"], "views": e["views"], "date": e["publishedAt"][:10]}
            for e in getj(u)["data"] if not e["nsfw"] and e["embedUrl"].startswith("https://")]


def commons(q):
    u = "https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(
        {"action": "query", "generator": "search", "gsrsearch": f"{q} filetype:video", "gsrnamespace": 6, "gsrlimit": 20,
         "prop": "videoinfo", "viprop": "size|timestamp", "format": "json"})
    return [{"p": "w", "id": e["title"][5:], "title": re.sub(r"\.\w+$", "", e["title"][5:]).replace("_", " "),
             "dur": int(e["videoinfo"][0].get("duration") or 0), "views": 0, "date": e["videoinfo"][0]["timestamp"][:10]}
            for e in getj(u).get("query", {}).get("pages", {}).values() if e.get("videoinfo")]


def niconico(q):
    u = "https://snapshot.search.nicovideo.jp/api/v2/snapshot/video/contents/search?" + urllib.parse.urlencode(
        {"q": q, "targets": "title", "fields": "contentId,title,lengthSeconds,viewCounter,startTime", "_sort": "-viewCounter", "_limit": 25,
         "_context": "the-ocho"})
    return [{"p": "n", "id": e["contentId"], "title": e["title"], "dur": e["lengthSeconds"], "views": e["viewCounter"],
             "date": e["startTime"][:10]} for e in getj(u)["data"]]


def bilibili(q):
    u = "https://api.bilibili.com/x/web-interface/search/type?" + urllib.parse.urlencode({"search_type": "video", "keyword": q, "page": 1})
    req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.bilibili.com/", "Cookie": f"buvid3={uuid.uuid4()}infoc"})
    r = json.load(open_https(req, timeout=40))
    if r.get("code") != 0:
        raise RuntimeError(f"bilibili {r.get('code')} {r.get('message')}")
    return [{"p": "b", "id": e["bvid"], "title": html.unescape(re.sub(r"<[^>]+>", "", e["title"])),
             "dur": sum(int(x) * 60 ** i for i, x in enumerate(reversed(e["duration"].split(":")))), "views": e["play"], "ts": e["pubdate"]}
            for e in r["data"].get("result") or [] if e.get("bvid")]


def vk(q):
    u = "https://api.vk.com/method/video.search?" + urllib.parse.urlencode(
        {"q": q, "count": 20, "adult": 0, "sort": 2, "v": "5.199", "access_token": os.environ["VK_TOKEN"]})
    r = getj(u)
    if "error" in r:
        raise RuntimeError(r["error"].get("error_msg"))
    return [{"p": "v", "id": f"{e['owner_id']}_{e['id']}", "title": e["title"], "dur": e["duration"], "views": e.get("views", 0),
             "ts": e["date"]} for e in r["response"]["items"] if e.get("player")]


def for_sport(i):
    s = SPORTS[i]
    if s["query"] == "-" or s["rating"] > 2:
        return []
    q = s["query"] or f"{s['name']} championship"
    plain = re.sub(r"\b(and|oddities|variants|games?|contests?)\b", " ", s["name"], flags=re.I)
    jobs = [("y", q, youtube), ("y", plain, youtube), ("y", f"{plain} tournament highlights", youtube), ("d", plain, dailymotion), ("a", " AND ".join(norm(plain).split()), archive), ("p", plain, peertube), ("w", plain, commons)]
    zh, ja, ru = NATIVE.get(s["name"], (None, None, None))
    if zh:                                          # the name alone, then with "final" and "championship"
        jobs += [("b", x, bilibili) for x in (zh, f"{zh} 决赛", f"{zh} 锦标赛")]
    if ja:
        jobs += [("n", x, niconico) for x in (ja, f"{ja} 大会", f"{ja} 選手権")]
    if os.environ.get("VK_TOKEN"):
        jobs += [("v", q, vk)] + ([("v", ru, vk)] if ru else [])
    elif ru and cache_path("v", ru).exists():       # filled by vk_browser.py
        jobs.append(("v", ru, vk))
    out, count, got = [], {}, set()
    for kind, query, fn in jobs:
        hits = cached(kind, query, fn)
        if kind == "y":                             # anything that could be a Short goes last
            hits = sorted(hits, key=lambda h: h["dur"] <= 185)
        for h in hits:
            if count.get(kind, 0) >= PER_SPORT[kind]:
                break
            if h["id"] in got or not 40 <= h["dur"] <= 14400 or (kind == "y" and h["views"] < 500):
                continue
            term = {"b": zh, "n": ja}.get(kind) or (ru if query == ru else None)
            if term and names_it(term, h["title"]):
                if h["dur"] > 7200 or not NATIVE_OK.search(h["title"]) or NATIVE_NO.search(h["title"]):
                    continue
                # Our word lists cannot read these titles, so build.py never rates them TV-G.
                out.append({**h, "sport": i, "via": "native", "term": term})
                got.add(h["id"])
                count[kind] = count.get(kind, 0) + 1
                continue
            if NOT_FOOTAGE.search(norm(h["title"])) and SPORTS[i]["cat"] != "games":
                continue
            if kind != "y" and not COMPETE.search(norm(h["title"])):
                continue
            if sport_of(h["title"]) != i or rate(i, [h["title"]])[0] > 2 or offtopic(h["title"]):
                continue
            out.append({**h, "sport": i, "via": "sport"})
            got.add(h["id"])
            count[kind] = count.get(kind, 0) + 1
    return out


CONTEST = re.compile(r"\b(champion\w*|tournament|match|league|cup|race|racing|contest|competition|finals?|sports?|game|games|"
                     r"highlights|world record|olympics?|vs|battle|derby|festival|players?)\b")
NOT_FOOTAGE = re.compile(r"\b(how to (draw|make|build|code|install)|programming|algorithm|tutorial|strategy|strategies|review|unboxing|roblox|"
                         r"lyrics?|lyric video|official (music )?video|music video|soundtrack|minecraft|gta|fortnite|gameplay|game ?play|walkthrough|"
                         r"simulator|asmr|betting|casino|full movie|movie|trailer|teaser|podcast|reaction|reacts?|cartoon|animation|nursery|"
                         r"ps[2345]|xbox|wii|steam|ios|android|app|mod|prank|drawing|coloring|for sale|price|dream meaning)\b")
FILLER = STOP | set("competitive professional pro extreme traditional amazing crazy insane actual real actually called thing things "
                    "found saw seen here there these those them have has had been being into onto over under after before then than "
                    "when while during between because some any all every each more most very much many such only also still even "
                    "not dont cant wont didnt doesnt isnt aint would could should will can may might must get got gets make made "
                    "makes making take takes going goes come comes belongs belong fits fit think thought know knew see watch "
                    "watching held holds hold play played playing plays player players season episode part clip live stream xpost "
                    "post crosspost reddit theocho ocho espn espn8 discovered til anyone else ever never always really quite pretty "
                    "awesome great good fun funny weird strange obscure bizarre odd wild cool interesting favorite favourite "
                    "german japanese english british american italian french irish dutch swedish finnish".split())


def words(t):
    return [w for w in norm(t).split() if len(w) > 2 and w not in FILLER and not w.isdigit()]


def subject(title):
    """The specific thing a post is about, as two to four distinctive words, or None if the title is vague."""
    t = re.sub(r"\[[^\]]*\]|\([^)]*\)|https?://\S+", " ", title)
    for part in re.split(r"\s[-|:~]+\s|[:|.!?,;]\s", t):
        w = list(dict.fromkeys(words(part)))
        known = sport_of(part) != UNKNOWN
        if (1 if known else 2) <= len(w) <= 4 and len(" ".join(w)) >= 5:
            return " ".join(w)
    return None


def same_subject(want, title):
    """Every distinctive word is present, allowing for plurals and joined words (foot golf, footgolf)."""
    have = norm(title)
    joined = have.replace(" ", "")
    return all(re.search(rf"\b{re.escape(w.rstrip('s'))}", have) or (len(w) > 4 and w.rstrip("s") in joined) for w in want.split())


SKIP = {l for l in (ROOT / "data/skip-subjects.txt").read_text().splitlines() if l and not l.startswith("#")}


def for_subject(job):
    want, sport, post = job
    if want in SKIP:
        return []
    if sport != UNKNOWN and SPORTS[sport]["rating"] > 2:
        return []
    ask = sport == UNKNOWN or HAVE[sport] < ENOUGH          # a full sport only reuses earlier answers
    hits = cached("y", want, youtube, ask)
    if len(want.split()) == 1 or sport == UNKNOWN:
        hits = hits + cached("y", f"{want} championship", youtube, ask)
    if sport != UNKNOWN:                            # these two rank loosely, so they must also speak of a competition
        for kind, q, fn in (("a", " AND ".join(want.split()), archive), ("p", want, peertube)):
            hits = hits + [h for h in cached(kind, q, fn, ask) if COMPETE.search(norm(h["title"]))]
    good, got = [], set()
    for h in sorted(hits, key=lambda h: (h["p"] == "y", h["dur"] <= 185)):
        if h["id"] in got or not 40 <= h["dur"] <= 14400 or (h["p"] == "y" and h["views"] < 200) or offtopic(h["title"]):
            continue
        t = norm(h["title"])
        own = sport_of(h["title"])
        if not same_subject(want, h["title"]) or NOT_FOOTAGE.search(t):
            continue
        if not CONTEST.search(t) and (sport == UNKNOWN or own != sport):
            continue
        i = own if sport == UNKNOWN else sport
        if rate(i, [h["title"]])[0] > 2:
            continue
        got.add(h["id"])
        good.append({**h, "sport": i, "via": "subject", "subject": want, "post": post})
    if sport == UNKNOWN and len(good) < 3:          # one lookalike is chance, three are a sport
        return []
    if len(good) < 6 and sport != UNKNOWN and len(want.split()) > 2:
        # "cargo bike polo" is rare, "bike polo" is not: widen to the last two words if they are the same sport
        wide = " ".join(want.split()[-2:])
        if sport_of(wide) == sport:
            good += [h for h in for_subject((wide, sport, post)) if h["id"] not in got]
    return good[:PER_SUBJECT]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--search-only", action="store_true", help="write the candidates but do not verify them")
    a = ap.parse_args()
    HAVE.update(on_air())
    posts = load("data/raw/posts.json")
    jobs = {}
    for p in posts:
        if p.get("removed_by_category") or p["over_18"] or offtopic(p["title"]):
            continue
        if not post_media(p) and p["is_self"]:
            continue                                # questions and chat, not footage
        want = subject(p["title"])
        if want:
            jobs.setdefault(" ".join(sorted(want.split())), (want, sport_of(p["title"]), p["id"]))
    jobs = list(jobs.values())
    print(f"{len(SPORTS) - 1} sports and {len(jobs)} specific subjects from {len(posts)} posts", flush=True)
    found = []
    with ThreadPoolExecutor(6) as ex:
        for n, r in enumerate(ex.map(for_sport, range(len(SPORTS) - 1)), 1):
            found += r
            if n % 50 == 0:
                print(f"  sports {n}", flush=True)
        for n, r in enumerate(ex.map(for_subject, jobs), 1):
            found += r
            if n % 100 == 0:
                print(f"  subjects {n}/{len(jobs)}", flush=True)
    # First find per subject first, then second finds and so on: if verification is cut short, variety survives.
    rank, order = Counter(), []
    for h in found:
        k = h.get("subject") or h["sport"]
        rank[k] += 1
        order.append((rank[k], len(order), h))
    out = {}
    for _, _, h in sorted(order, key=lambda x: x[:2]):
        out.setdefault((h["p"], h["id"]), h)
    out = list(out.values())
    save("data/raw/located.json", out)
    print(f"{len(out)} candidates", flush=True)
    if a.search_only:
        return
    # YouTube results still need the embed, age and Shorts checks, which build.py enforces.
    done = verify.check_all([(h["p"], h["id"]) for h in out if h["p"] in "ab"] + top_up(out, HAVE))
    by = {}
    for h in out:
        by[h["p"], h["via"]] = by.get((h["p"], h["via"]), 0) + 1
    print(f"locate {'OK' if done else 'PARTIAL (YouTube asked for a pause; run again later)'}: {len(out)} videos {by}, covering {len({h['sport'] for h in out})} sports")


if __name__ == "__main__":
    main()
