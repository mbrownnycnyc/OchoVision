# OchoVision

A 1990s cable box for the sports nobody else will broadcast. It reads the history of
[r/theocho](https://www.reddit.com/r/theocho/), works out which sport each post shows, checks that
the video still plays, finds more footage of the same sports, and airs the lot on a scrolling
programme guide with elevator music.

The site is static: `public/` is everything. There is no server code and no API key.

- [ARCHITECTURE.md](ARCHITECTURE.md): how it works, and where the video links are
- [CONTRIB.md](CONTRIB.md): rules for contributors, human or agent
- [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md): findings and accepted risks

## Run it

```bash
python3 -m http.server 8080 -d public     # http://localhost:8080
docker compose up -d --build              # http://localhost:8088 (PORT=... to change)
```

It has to be served over http(s); opening `index.html` as a file will not work.

| Key | Does | Key | Does |
|---|---|---|---|
| Arrows, Enter | browse and watch | `M` | menu: filters, parental lock |
| Page Up / Down, digits | change channel | `S` | search sports and videos |
| `G` or Esc | back to the guide | `I` | rating, links, hide this video |
| `+` `-` `X` | volume, mute | `N` | skip a clip |
| `P` | power | `F` | full screen |
| Space | pause | `C` | captions (YouTube) |

## How the schedule works

Programmes are computed from the clock, the channel and your filters (`public/js/schedule.js`), so two people
with the same filters see the same thing at the same moment. Time is cut into half hours. Videos of 20 minutes
or more get their own programme (red), a sport with enough clips gets its own half hour, and the rest air as
clip reels. Green means every video in it is TV-G. Tuning in joins a show as far in as the
clock says. If YouTube's embedded player
refuses to start partway, the clip starts from the top and a link opens it on youtube.com at the right second. Choosing something that is not on yet plays it "from tape".

## Permalinks and picture in picture

The ticker under the TV shows what is on. Hover to stop it; the name is the clip's permalink. A click copies it and
puts it in the address bar. The page where a clip came from is linked under Info. Links look like
`#ch08/1m1vfhr`: the channel, then the video. A link plays its video and then returns to live TV on that channel. It ignores
the other filters but never the rating limit, and it stops working if the video leaves the listings.

"Picture in picture when you switch tabs" is in the Menu and off by default. Off stops Firefox and LibreWolf popping out
Reddit and YouTube clips; other embedded players cannot be controlled from here. On leaves it to the browser.

## Filters

Rating, years, sound, kind of sport, length, source, Reddit score, and original posts versus footage we located.
Clips with no sound track are left out unless you include them under Sound. Filters rebuild every channel. They are kept in the browser only.

**Ratings are estimates.** Nobody has watched all of this. The rating comes from the sport
(`pipeline/sports.txt`), words in the titles, Reddit's NSFW flag and YouTube's age limit, and only ever goes up.
TV-G requires a recognised, tame sport. It cannot see what is in the picture or hear the soundtrack, and
YouTube may show its own ads and suggestions. The PIN lock is a speed bump, not security. Correct a video in
`data/overrides.json`: `{"<post id>": {"rating": 2, "why": "..."}}`, or `"hide": true`, or `"sport": "Crokinole"`.

## Rebuilding the listings

```bash
./refresh.sh          # new posts since last time
SINCE=2016-01-01 ./refresh.sh full
```

| Step | What it does |
|---|---|
| `import_dump.py` | One-off: loads the whole history (2011 to 2025) from a per-subreddit archive file. Instructions are in the script. |
| `fetch.py` | Pages through a Reddit archive. Reddit itself stops at about 1,000 posts, so this uses PullPush, with Arctic Shift as a stand-in. Both are volunteer-run and often down; the script waits and resumes. |
| `verify.py` | Checks each link plays and gets its length. Tags YouTube Shorts and drops videos that forbid embedding. |
| `locate.py` | Searches for each sport on YouTube, Dailymotion, the Internet Archive, PeerTube and Wikimedia Commons, on Bilibili and Niconico by native name (`native.txt`), and for the exact subject of every post ("Cargo Bike Polo"). A result counts only if its title names the same thing; outside YouTube it must also mention a competition. |
| `build.py` | Applies ratings and writes `public/data/guide.json` and `data/report.json`. |

**Dailymotion** is searched but kept off the air for now: its player refused our address (403). See `OFF_AIR` in `build.py`.

Everything fetched is cached in `data/raw/` (not in git), so re-runs only do new work. This follows the
mix archives' approach: cached searches, strict matching, nothing uncertain shown.

**VK Video**: VK's API search needs a `video` permission it has [stopped granting](https://dev.vk.ru/ru/method/video.search).
`.venv/bin/python pipeline/vk_browser.py` instead searches in a separate, logged-out LibreWolf or Firefox, one Russian
sport name (`native.txt`) every 20 seconds. VK's robots.txt asks crawlers to stay off search, so run it by hand and
rarely; it stops at the first captcha or block. VK shows only "2 years ago", so those dates are approximate.
Run `locate.py` and `build.py` afterwards. You can also paste links from any supported site into `data/extra-links.txt`.

## Left out on purpose

Posts removed by moderators or deleted by their author, spam, reposts, dead links.
YouTube Shorts only air inside clip reels: never as a programme, in a sport's own half hour, or in search.
No video is copied: everything streams from where it was published.

## License

[WTFPL](LICENSE). It covers this project's own code. The library and fonts below keep their own licenses, and the videos
belong to whoever published them.

## Credits

[hls.js](https://github.com/video-dev/hls.js) (Apache 2.0), [VT323](https://fonts.google.com/specimen/VT323) and
[DSEG](https://github.com/keshikan/DSEG) fonts (SIL OFL 1.1; license texts in `public/fonts/`). VT323 is cut down to the
characters the page uses; DSEG7 Classic Bold is the unmodified v0.46 file. The music is generated in the browser by
`public/js/muzak.js`. Not affiliated with ESPN or Reddit.

YouTube limits a busy address, and that can also spoil viewing from the same network. Set `OCHO_NIGHT=1-7` to make
`verify.py` and `locate.py` check YouTube videos only between 1 and 7 am.

VK Video refuses pages opened by a bare IP address, so its shows are hidden there; use a host name.

The site is published at https://ochovision.pages.dev from GitLab only: pushes to main there publish `public/` once the masked CI variables `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` are set.
