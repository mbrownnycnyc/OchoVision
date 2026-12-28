"""Step 2: check that every video linked from r/theocho still plays, and get its length.

Reddit clips: read the public HLS playlist. Everything else: yt-dlp metadata (no download),
which also reports YouTube's age limit and whether embedding is allowed.
One small JSON per video in data/raw/media/, so re-runs only check what is new.
Temporary failures are never cached as dead.
"""
import argparse
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import yt_dlp
from common import RAW, ROOT, UA, load, media_id, open_https, post_media, valid

URL = {"y": "https://www.youtube.com/watch?v={}", "v": "https://vk.com/video{}",
       "d": "https://www.dailymotion.com/video/{}", "m": "https://vimeo.com/{}",
       "s": "https://streamable.com/{}", "a": "https://archive.org/details/{}",
       "n": "https://www.nicovideo.jp/watch/{}", "b": "https://www.bilibili.com/video/{}",
       "t": "https://rutube.ru/video/{}/"}
DEAD = re.compile(r"unavailable|private|removed|terminated|not exist|not found|404|410|no longer|deleted|"
                  r"copyright|not available|members-only|age.restricted|confirm your age|This live event|"
                  r"No video formats|violat|No video could be found|Premieres in|Unsupported URL|HTTP Error 403", re.I)
BLOCKED = re.compile(r"not a bot|HTTP Error 429|rate.limit|try again later", re.I)
stop = threading.Event()
lock = threading.Lock()
pause = {"until": 0.0, "count": 0}


def off_hours():
    """YouTube limits a whole address, viewers included, so with OCHO_NIGHT=1-7 it is only asked in those hours."""
    w = os.environ.get("OCHO_NIGHT")
    if w:
        a, b = map(int, w.split("-"))
        while not a <= time.localtime().tm_hour < b and not stop.is_set():
            time.sleep(60)


class Throttled(Exception):
    """The site is limiting us. Never a verdict on the video."""


def throttled():
    """Everyone waits five minutes; after a dozen of those, give up until the next run."""
    with lock:
        if time.time() < pause["until"]:
            return
        pause["count"] += 1
        pause["until"] = time.time() + 300
        print(f"  throttled, pausing 5 minutes ({pause['count']})", flush=True)
        if pause["count"] > 12:
            stop.set()


def path(m):
    if not valid(*m):
        raise ValueError(f"odd id: {m}")
    return RAW / "media" / m[0] / f"{m[1]}.json"


def text(url):
    return open_https(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30).read().decode()


def check_reddit(vid):
    base = f"https://v.redd.it/{vid}/"
    try:
        master = text(base + "HLSPlaylist.m3u8")
        if "#EXTM3U" not in master:
            return {"ok": False, "why": "no playlist"}
        subs = [l for l in master.splitlines() if l and not l.startswith("#")]
        res = [tuple(map(int, r)) for r in re.findall(r"RESOLUTION=(\d+)x(\d+)", master)]
        dur = sum(map(float, re.findall(r"#EXTINF:([\d.]+)", text(base + subs[0])))) if subs else 0
        w, h = max(res) if res else (0, 0)
        return {"ok": dur > 0, "dur": round(dur), "w": w, "h": h, "audio": "TYPE=AUDIO" in master}
    except urllib.error.HTTPError as e:
        if e.code in (403, 404, 410):
            return {"ok": False, "why": f"HTTP {e.code}"}
        raise


def check_imgur(vid):
    """Old Imgur "gifv" clips: silent MP4s. Removed ones redirect to a placeholder."""
    url = f"https://i.imgur.com/{vid}.mp4"
    opener = urllib.request.build_opener(NoRedirect)
    for part in ("bytes=0-65535", "bytes=-65536"):      # the header sits at either end of the file
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": part})
        try:
            r = opener.open(req, timeout=30)
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 403, 404, 410):
                return {"ok": False, "why": f"HTTP {e.code}"}
            raise
        data = r.read(70000)
        at = data.find(b"mvhd")
        if at > 0:
            v1 = data[at + 4] == 1
            o = at + (24 if v1 else 16)
            scale = int.from_bytes(data[o:o + 4], "big")
            dur = int.from_bytes(data[o + 4:o + (12 if v1 else 8)], "big")
            return {"ok": scale > 0 and dur > 0, "dur": round(dur / max(scale, 1)), "audio": False}
    return {"ok": False, "why": "not a video"}


def seconds(v):
    try:
        return sum(float(x) * 60 ** i for i, x in enumerate(reversed(str(v).split(":"))))
    except ValueError:
        return 0


def pick_archive(files):
    """The lightest browser-playable copy of an item's main (longest) video, or None."""
    c = [(f["name"], seconds(f.get("length")), int(f.get("size") or 0)) for f in files
         if f["name"].lower().endswith((".mp4", ".m4v", ".webm")) and not f.get("private")]
    c = [f for f in c if f[1] > 0 and f[2] > 0]
    if not c:
        return None
    longest = max(f[1] for f in c)
    return min((f for f in c if longest - f[1] < 4), key=lambda f: f[2])


def check_archive(vid):
    m = json.loads(text(f"https://archive.org/metadata/{urllib.parse.quote(vid)}"))
    f = pick_archive(m.get("files") or [])
    if m.get("is_dark") or not f or (m.get("metadata") or {}).get("access-restricted-item"):
        return {"ok": False, "why": "no playable file"}
    mbps = f[2] * 8 / f[1] / 1e6
    md = m["metadata"]
    title = md.get("title") or ""
    return {"ok": mbps <= 6, "why": "" if mbps <= 6 else f"file too heavy to stream ({mbps:.0f} Mbps)", "dur": round(f[1]), "file": f[0],
            "title": title if isinstance(title, str) else title[0], "date": re.sub(r"\D", "", str(md.get("publicdate") or ""))[:8]}


def check_bilibili(vid):
    """One entry can hold several videos. The search adds their lengths up, but the embedded player shows only the first."""
    r = json.loads(text(f"https://api.bilibili.com/x/player/pagelist?bvid={vid}"))
    if r["code"] in (-404, 62002, 62004):
        return {"ok": False, "why": f"Bilibili {r['code']}"}
    if r["code"] != 0:
        raise Throttled(f"Bilibili {r['code']}")
    dur = r["data"][0]["duration"]
    return {"ok": dur > 0, "dur": dur}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a):
        return None


def is_short(vid):
    """YouTube serves /shorts/<id> for a Short and redirects to /watch for anything else."""
    req = urllib.request.Request(f"https://www.youtube.com/shorts/{vid}", method="HEAD", headers={"User-Agent": "Mozilla/5.0"})
    try:
        return urllib.request.build_opener(NoRedirect).open(req, timeout=20).status == 200
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307, 308):
            return False
        raise


def check_other(m):
    opts = {"quiet": True, "no_warnings": True, "skip_download": True, "socket_timeout": 30,
            "noplaylist": True}
    try:
        with yt_dlp.YoutubeDL(opts) as y:
            d = y.extract_info(URL[m[0]].format(m[1]), download=False, process=False)
    except yt_dlp.utils.DownloadError as e:
        msg = str(e)
        if BLOCKED.search(msg):
            raise Throttled(msg)
        if DEAD.search(msg):
            return {"ok": False, "why": re.sub(r"\x1b\[[\d;]*m", "", msg)[:160]}
        raise
    if not d.get("title") and not d.get("duration"):
        raise Throttled("blank reply")              # seen when YouTube is limiting us; says nothing about the video
    embed = d.get("playable_in_embed")
    dur = d.get("duration") or 0
    live = d.get("live_status") in ("is_live", "is_upcoming")
    return {"ok": bool(dur) and embed is not False and not live, "dur": round(dur), "title": d.get("title"),
            "channel": d.get("channel") or d.get("uploader"), "age": d.get("age_limit") or 0, "embed": embed,
            "date": d.get("upload_date"), "cats": d.get("categories") or [], "views": d.get("view_count"),
            "w": d.get("width"), "h": d.get("height")}


def known(m):
    """The cached verdict only; never touches the network."""
    if not valid(*m):
        return None
    f = path(m)
    return json.loads(f.read_text()) if f.exists() else None


def needs_short_check(m, r):
    return m[0] == "y" and r["ok"] and r["dur"] <= 185 and "short" not in r      # Shorts run to 3 minutes


def check(m, gap=0.0):
    """Cached verdict for one video, or None if it could not be decided right now."""
    f = path(m)
    r = known(m)
    if r and not needs_short_check(m, r):
        return r
    if m[0] == "y":
        off_hours()
    if m[0] not in "ria":
        time.sleep(max(0, pause["until"] - time.time()))
    if stop.is_set():
        return None
    try:
        r = r or {"r": lambda: check_reddit(m[1]), "i": lambda: check_imgur(m[1]), "a": lambda: check_archive(m[1]), "b": lambda: check_bilibili(m[1])}.get(m[0], lambda: check_other(m))()
        if needs_short_check(m, r):
            r["short"] = is_short(m[1])             # kept, but only aired inside clip reels
    except Throttled:
        throttled()
        return None
    except Exception as e:                      # network trouble: leave undecided, retry next run
        print(f"  ? {m[0]}/{m[1]} {str(e)[:140]}", flush=True)
        return None
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(r))
    time.sleep(gap)
    return r


def check_all(media):
    """Checks everything not yet decided; a second pass picks up what throttling interrupted."""
    return check_once(media) and (check_once(media, "retry: ") or not stop.is_set())


def check_once(media, label=""):
    media = [m for m in dict.fromkeys(media) if valid(*m)]
    todo = [m for m in media if not (r := known(m)) or needs_short_check(m, r)]
    print(f"{label}{len(media)} videos, {len(todo)} to check", flush=True)
    red = [m for m in todo if m[0] in "ria"]
    oth = [m for m in todo if m[0] not in "ria"]
    with ThreadPoolExecutor(6) as a, ThreadPoolExecutor(3) as b:
        fs = [a.submit(check, m, 0.1) for m in red] + [b.submit(check, m, 0.8) for m in oth]
        for n, f in enumerate(fs, 1):
            f.result()
            if n % 100 == 0:
                print(f"  {n}/{len(fs)}", flush=True)
    return not stop.is_set()


def main():
    argparse.ArgumentParser(description=__doc__).parse_args()
    posts = load("data/raw/posts.json")
    if posts is None:                           # allow running while the fetch is still going
        posts = [p for f in (RAW / "reddit").glob("*/*.json") for p in json.loads(f.read_text())]
    media = [m for p in posts for m in post_media(p)]
    extra = (ROOT / "data/extra-links.txt").read_text().splitlines()
    media += [m for l in extra if not l.startswith("#") and (m := media_id(l))]
    done = check_all(media)
    got = [known(m) for m in set(media)]
    ok = sum(1 for g in got if g and g["ok"])
    print(f"verify OK: {ok} playable, {sum(1 for g in got if g and not g['ok'])} dead or not embeddable, "
          f"{sum(1 for g in got if not g)} undecided")
    if not done:
        sys.exit("verify FAILED: a site asked for a bot check; wait a while and run again to resume")


if __name__ == "__main__":
    main()
