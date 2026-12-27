"""Optional: search VK Video in a real, logged-out LibreWolf or Firefox, one Russian sport name at a time.

VK's API needs a permission it no longer hands out. This opens the ordinary search page in a separate
browser with an empty profile, driven over Marionette (the browser's own control port, local only).
VK's robots.txt asks crawlers to stay off search, so this is slow, run by hand, never part of refresh.sh,
and stops at the first captcha, block or login wall. Results go in the search cache for locate.py.
"""
import argparse
import hashlib
import json
import os
import random
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.parse

from common import RAW
from locate import NATIVE

JS = r"""
const out = [], seen = new Set();
for (const a of document.querySelectorAll('a[href*="/video-"],a[href*="/video"]')) {
  const m = a.href.match(/\/video(-?\d+_\d+)/); if (!m) continue;
  let box = a; for (let i = 0; i < 7 && box.parentElement; i++) {
    const ids = new Set([...box.parentElement.querySelectorAll('a[href*="/video"]')].map(x => (x.href.match(/\/video(-?\d+_\d+)/) || [])[1]).filter(Boolean));
    if (ids.size > 1) break; box = box.parentElement; }
  if (seen.has(m[1])) continue; seen.add(m[1]);
  out.push({id: m[1], text: box.innerText, labels: [...box.querySelectorAll('[title],[aria-label]')].map(x => x.title || x.getAttribute('aria-label')).slice(0, 6)});
}
return {url: location.href, title: document.title, body: document.body.innerText.slice(0, 1500), items: out};
"""
WALL = re.compile(r"captcha|капч|не робот|not a robot|доступ ограничен|access denied|too many requests|слишком много|подозрительн", re.I)
AGO = {"секунд": 0, "минут": 0, "час": 0, "ден": 1, "дн": 1, "вчера": 1, "недел": 7, "месяц": 30, "год": 365, "лет": 365}


class Marionette:
    def __init__(self, port):
        for _ in range(60):
            try:
                self.s = socket.create_connection(("127.0.0.1", port), timeout=90)
                break
            except OSError:
                time.sleep(0.5)
        else:
            sys.exit("the browser did not open its control port")
        self.n = 0
        self.read()
        self.call("WebDriver:NewSession", {})

    def read(self):
        size = b""
        while (c := self.s.recv(1)) != b":":
            if not c:
                raise ConnectionError("browser closed")
            size += c
        data = b""
        while len(data) < int(size):
            data += self.s.recv(int(size) - len(data))
        return json.loads(data)

    def call(self, name, args):
        self.n += 1
        msg = json.dumps([0, self.n, name, args]).encode()
        self.s.sendall(str(len(msg)).encode() + b":" + msg)
        _, _, err, res = self.read()
        if err:
            raise RuntimeError(f"{name}: {err.get('message')}")
        return res


def cache_file(term):
    # A short file name, not a security measure.
    return RAW / "search" / f"v-{hashlib.sha1(term.encode(), usedforsecurity=False).hexdigest()[:16]}.json"  # nosemgrep: insecure-hash-algorithm-sha1


def parse(x):
    """One result card: length on the thumbnail, then title, channel, 'views · age'."""
    lines = [l.strip() for l in x["text"].splitlines() if l.strip()]
    clock = next((l for l in lines if re.fullmatch(r"(\d+:)?\d{1,2}:\d\d", l)), None)
    age = next((l for l in lines if re.search(r"назад|вчера|сегодня|\bago\b", l)), "")
    rest = [l for l in lines if l not in (clock, age) and not re.fullmatch(r"(U?HD|FHD|QHD|SD|4K|8K|2K|LIVE)", l)
            and not re.search(r"просмотр|\bviews?\b", l)]
    if not clock or not rest:
        return None
    v = re.search(r"([\d.,\s]+)\s*(тыс|млн|K|M)?", age or "")
    views = float(re.sub(r"[^\d.]", "", v[1].replace(",", ".")) or 0) * {"тыс": 1e3, "K": 1e3, "млн": 1e6, "M": 1e6}.get(v[2], 1) if v else 0
    days = 0
    if m := re.search(r"(?:(\d+)\s+)?(секунд|минут|час|ден|дн|вчера|недел|месяц|год|лет)\w*(?:\s+назад)?\s*$", age):
        days = int(m[1] or 1) * AGO[m[2]]
    return {"p": "v", "id": x["id"], "title": rest[0], "dur": sum(int(n) * 60 ** i for i, n in enumerate(reversed(clock.split(":")))),
            "views": int(views), "date": time.strftime("%Y-%m-%d", time.gmtime(time.time() - days * 86400)), "approx": True}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--limit", type=int, default=999)
    ap.add_argument("--dump", action="store_true", help="print the raw cards")
    a = ap.parse_args()
    terms = [t[2] for t in NATIVE.values() if len(t) > 2 and t[2] and not cache_file(t[2]).exists()][:a.limit]
    exe = shutil.which("librewolf") or shutil.which("firefox") or sys.exit("needs LibreWolf or Firefox")
    profile = tempfile.mkdtemp(prefix="ocho-vk-")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    with open(os.path.join(profile, "user.js"), "w") as f:
        f.write(f'user_pref("marionette.port", {port});\nuser_pref("media.autoplay.default", 5);\nuser_pref("browser.shell.checkDefaultBrowser", false);\n')
    proc = subprocess.Popen([exe, "--headless", "--no-remote", "--new-instance", "--profile", profile, "--marionette"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        m = Marionette(port)
        for n, term in enumerate(terms, 1):
            m.call("WebDriver:Navigate", {"url": "https://vkvideo.ru/?q=" + urllib.parse.quote(term)})
            page = {"items": []}
            for _ in range(10):
                time.sleep(2)
                page = m.call("WebDriver:ExecuteScript", {"script": JS, "args": []})["value"]
                if page["items"] or WALL.search(page["body"]):
                    break
            if WALL.search(page["title"] + page["body"]) or "vkvideo.ru" not in page["url"] or "challenge" in page["url"]:
                sys.exit(f"vk STOPPED at '{term}': VK showed a block or check page ({page['url'][:80]})")
            if a.dump:
                print(json.dumps(page, ensure_ascii=False)[:5000])
            hits = [h for h in map(parse, page["items"]) if h]
            if not page["items"] and "ничего не найдено" not in page["body"].lower() and "nothing" not in page["body"].lower():
                print(f"  ? '{term}': no results on the page, not cached", flush=True)
                continue
            cache_file(term).parent.mkdir(parents=True, exist_ok=True)
            cache_file(term).write_text(json.dumps({"q": term, "hits": hits}))
            print(f"  {n}/{len(terms)} {term}: {len(hits)}", flush=True)
            if n < len(terms):
                time.sleep(random.uniform(15, 25))
        print("vk OK")
    finally:
        proc.terminate()
        proc.wait(20)
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == "__main__":
    main()
