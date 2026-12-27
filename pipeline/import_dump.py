"""Step 1, bulk: load the history from a per-subreddit dump instead of paging an API.

Academic Torrents carries the Reddit archive split by subreddit ("Subreddit comments/submissions",
info hash 3e3f64dee22dc304cdd2546254ca1f8e8ae542b4 runs to the end of 2025). Any torrent client
can fetch just reddit/subreddits25/theocho_submissions.zst (9 MB) out of it. Then:

    python pipeline/import_dump.py theocho_submissions.zst

It lands in the same cache fetch.py uses; run fetch.py --update afterwards for newer posts.
"""
import io
import json
import sys

try:
    from compression import zstd                        # Python 3.14+
    def reader(path): return zstd.open(path, "rt", encoding="utf-8", options={zstd.DecompressionParameter.window_log_max: 31})
except ImportError:
    import zstandard
    def reader(path): return io.TextIOWrapper(zstandard.ZstdDecompressor(max_window_size=2**31).stream_reader(open(path, "rb")), encoding="utf-8")

from common import ROOT
from fetch import slim, write

if __name__ == "__main__":
    posts = [slim(p) for p in map(json.loads, reader(sys.argv[1])) if p.get("subreddit", "").lower() == "theocho"]
    out = ROOT / "data/raw/reddit/dump/dump.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(posts))
    print(f"import OK: {len(posts)} posts, {len(write(0))} in total")
