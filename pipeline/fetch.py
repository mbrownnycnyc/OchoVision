"""Step 1: pull every r/theocho submission from a Reddit archive.

Reddit's own API caps listings at about 1,000 posts and blocks anonymous JSON, so this
reads PullPush (https://pullpush.io), the public Pushshift successor. Arctic Shift is
supported as an alternative (--source arctic) with the same paging.

Pages backwards from now to --since, 100 posts at a time, one request at a time. Every
page is cached in data/raw/reddit/<source>/ so an interrupted run resumes; --update re-reads
from the newest end until it reaches posts we already have.
"""
import argparse, calendar, json, sys, time, urllib.error, urllib.parse, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UA = "the-ocho-guide/1.0"
SOURCES = {
    "pullpush": "https://api.pullpush.io/reddit/search/submission/?",
    "arctic": "https://arctic-shift.photon-reddit.com/api/posts/search?",
}
KEEP = ("id", "title", "url", "domain", "created_utc", "score", "num_comments", "over_18",
        "is_video", "is_self", "link_flair_text", "removed_by_category", "permalink",
        "url_overridden_by_dest", "selftext")


def slim(p):
    """Keep only what the later steps read, plus the embedded-media facts."""
    out = {k: p.get(k) for k in KEEP}
    src = p
    if p.get("crosspost_parent_list"):          # crossposts keep their media on the parent
        src = p["crosspost_parent_list"][0]
        out["crosspost_from"] = src.get("subreddit")
        out["crosspost_id"] = src.get("id")
        out["url"] = src.get("url") or out["url"]
        out["domain"] = src.get("domain") or out["domain"]
        out["over_18"] = bool(out["over_18"] or src.get("over_18"))
    media = src.get("secure_media") or src.get("media") or {}
    if media.get("oembed"):
        o = media["oembed"]
        out["oembed"] = {k: o.get(k) for k in ("title", "author_name", "provider_name", "thumbnail_url")}
    if media.get("reddit_video"):
        v = media["reddit_video"]
        out["reddit_video"] = {k: v.get(k) for k in ("fallback_url", "hls_url", "duration", "width", "height", "has_audio")}
    return out


def get(source, before, retries=40):
    """One page of posts older than `before`. These are volunteer-run services that go down for
    minutes at a time, so waits grow to five minutes and the other archive is tried in between."""
    q = {"subreddit": "theocho", "before": int(before)}
    other = next(s for s in SOURCES if s != source)
    for i in range(retries):
        use = other if i % 3 == 2 else source
        url = SOURCES[use] + urllib.parse.urlencode({**q, **({"size": 100} if use == "pullpush" else {"limit": 100, "sort": "desc"})})
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            data = json.load(urllib.request.urlopen(req, timeout=180)).get("data")
            if data is None:
                raise ValueError("no data in reply")
            return data
        except (OSError, ValueError) as e:
            wait = min(300, 20 * (i + 1))
            print(f"  {time.strftime('%H:%M')} {use} retry {i + 1}/{retries} in {wait}s: {e!r}", flush=True)
            time.sleep(wait)
    sys.exit("fetch FAILED: archive did not answer; run again later to resume")


def write(since):
    """posts.json from everything cached so far, whichever archive it came from, oldest first."""
    posts = {}
    for f in sorted((ROOT / "data/raw/reddit").glob("*/*.json")):
        for p in json.loads(f.read_text()):
            old = posts.get(p["id"])
            # Copies differ: keep the higher score, and remember a removal seen by either.
            if old:
                p["score"] = max(p.get("score") or 0, old.get("score") or 0)
                p["removed_by_category"] = p.get("removed_by_category") or old.get("removed_by_category")
            posts[p["id"]] = p
    keep = sorted((p for p in posts.values() if float(p["created_utc"]) >= since), key=lambda p: float(p["created_utc"]))
    (ROOT / "data/raw/posts.json").write_text(json.dumps(keep))
    return keep


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", default="2020-01-01", help="oldest date to fetch, YYYY-MM-DD")
    ap.add_argument("--source", choices=SOURCES, default="pullpush")
    ap.add_argument("--update", action="store_true", help="only fetch posts newer than the cache")
    ap.add_argument("--cached", action="store_true", help="no network: rebuild posts.json from the cache")
    a = ap.parse_args()
    since = calendar.timegm(time.strptime(a.since, "%Y-%m-%d"))
    cache = ROOT / "data/raw/reddit" / a.source
    cache.mkdir(parents=True, exist_ok=True)
    if a.cached:
        print(f"fetch OK: {len(write(since))} cached posts")
        return

    posts = {}
    for f in (ROOT / "data/raw/reddit").glob("*/*.json"):
        for p in json.loads(f.read_text()):
            posts[p["id"]] = p
    times = [int(float(p["created_utc"])) for p in posts.values()]
    newest = max(times, default=0)
    # a fresh run starts now; a resumed run continues below the oldest cached post
    cursor = int(time.time()) if a.update or not times else min(times)
    stop = newest if a.update else since
    while cursor > stop:
        page = [slim(p) for p in get(a.source, cursor)]
        if not page:
            break
        oldest = min(int(float(p["created_utc"])) for p in page)
        (cache / f"{cursor}.json").write_text(json.dumps(page))
        posts.update({p["id"]: p for p in page})
        print(f"{time.strftime('%Y-%m-%d', time.gmtime(oldest))}  +{len(page)}  total {len(posts)}", flush=True)
        if oldest >= cursor:
            break
        cursor = oldest
        time.sleep(6)

    keep = write(since)
    print(f"fetch OK: {len(keep)} posts since {a.since}")


if __name__ == "__main__":
    main()
