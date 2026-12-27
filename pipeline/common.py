import json
import re
import unicodedata
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data/raw"
UA = "the-ocho-guide/1.0"

YT = re.compile(r"(?:youtube(?:-nocookie)?\.com/(?:watch\?(?:[^#]*&)?v=|embed/|shorts/|live/|v/)|youtu\.be/)([\w-]{11})")
PATTERNS = [
    ("r", re.compile(r"v\.redd\.it/([a-z0-9]{8,})")),
    ("y", YT),
    ("v", re.compile(r"vk(?:video)?\.(?:com|ru)/(?:.*?z=)?(?:video|clip)(-?\d+_\d+)")),
    ("d", re.compile(r"(?:dailymotion\.com/(?:embed/)?video/|dai\.ly/)([a-z0-9]+)", re.I)),
    ("m", re.compile(r"vimeo\.com/(?:video/|channels/\w+/)?(\d{6,})")),
    ("s", re.compile(r"streamable\.com/(?:[eso]/)?([a-z0-9]{4,})", re.I)),
    ("a", re.compile(r"archive\.org/(?:details|embed)/([\w.-]+)")),
    ("i", re.compile(r"i\.imgur\.com/(\w{5,8})\.(?:gifv|mp4|webm|gif)")),
    ("n", re.compile(r"(?:nicovideo\.jp/watch/|nico\.ms/)((?:sm|so|nm)\d+)")),
    ("b", re.compile(r"bilibili\.com/video/(BV\w{10})")),
    ("t", re.compile(r"rutube\.ru/(?:video|play/embed)/([0-9a-f]{32})")),
]


def media_id(url):
    """(provider, id) for a link we know how to play, else None."""
    for provider, rx in PATTERNS:
        m = rx.search(url or "")
        if m:
            return provider, m.group(1)
    return None


# Ids come from posts and other sites' search results, and end up in file names and player addresses.
ID_OK = {k: re.compile(v, re.A) for k, v in {
    "r": r"[a-z0-9]+", "y": r"[\w-]{11}", "v": r"-?\d+_\d+", "d": r"\w+", "m": r"\d+", "s": r"\w+", "a": r"\w[\w.-]*", "i": r"\w+",
    "n": r"(?:sm|so|nm)\d+", "b": r"BV\w{10}", "t": r"[0-9a-f]{32}", "p": r"[a-z0-9][a-z0-9.-]*/[\w-]+", "o": r"[\w@:.-]+"}.items()}


def valid(provider, vid):
    """Wikimedia names are free text and are only ever percent-encoded into an address."""
    if provider == "w":
        return "/" not in vid and "\\" not in vid
    return provider in ID_OK and bool(ID_OK[provider].fullmatch(vid))


def open_https(req, timeout):
    """urlopen also reads file:// and ftp://. Nothing here should."""
    url = req if isinstance(req, str) else req.full_url
    if not url.startswith("https://"):
        raise ValueError(f"not https: {url[:80]}")
    return urllib.request.urlopen(req, timeout=timeout)  # nosemgrep: dynamic-urllib-use-detected


def norm(s):
    """Plain ASCII words. Titles in other scripts come out empty; native() compares those."""
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s.replace("'", "")).split())


def post_media(p):
    """Playable links in a post: its own URL first, then any in the self text."""
    out = []
    for u in [p.get("url_overridden_by_dest"), p.get("url")] + re.findall(r"https?://[^\s)\]]+", p.get("selftext") or ""):
        m = media_id(u)
        if m and m not in out:
            out.append(m)
    return out


def load(path, default=None):
    path = ROOT / path
    return json.loads(path.read_text()) if path.exists() else default


def save(path, obj, **kw):
    path = ROOT / path
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, **kw))
