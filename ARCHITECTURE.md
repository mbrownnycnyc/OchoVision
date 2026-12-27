# Architecture

OchoVision is a static web page and a set of Python scripts. The scripts build one JSON file of video
references. The page turns that file into a television schedule and plays each video from the site that hosts it.
There is no application server, database or user account.

The diagrams follow the [C4 model](https://c4model.com/) and use the
[Okabe-Ito palette](https://jfly.uni-koeln.de/color/), which stays distinguishable with colour vision deficiency.

| Colour | Meaning |
|---|---|
| Blue `#0072B2` | Person |
| Sky blue `#56B4E9` | Part of this system that runs in the browser |
| Green `#009E73` | Part of this system that runs offline, or a build step |
| Orange `#E69F00` | Data file |
| Purple `#CC79A7` | External system |

## Where the video links are

No video is stored in the repository, and most links are not written out as URLs. `public/data/guide.json` holds a
site code and a video ID for each entry. The page builds the address when it needs it.

| Field | Meaning | Example |
|---|---|---|
| `i` | Entry ID: the Reddit post ID, or `x` + site + ID for footage found by search | `11mq5d2` |
| `p` | Site code | `y` |
| `v` | Video ID on that site | `mhSBfxK-Cc0` |
| `t`, `s` | Title; index into `sports` | |
| `d` | Length in seconds | |
| `y`, `m` | Year; date | |
| `r`, `w` | Rating 0 to 3 (TV-G, TV-PG, TV-14, TV-MA); reason for it | |
| `u` | Reddit score | |
| `l`, `h`, `q` | Set when found by search; a YouTube Short; silent | |
| `f` | File name, Internet Archive only | |

Site codes: `y` YouTube, `r` Reddit, `i` Imgur, `v` VK Video, `a` Internet Archive, `b` Bilibili, `n` Niconico,
`p` PeerTube, `s` Streamable, `m` Vimeo, `w` Wikimedia Commons, `t` Rutube, `d` Dailymotion (off air).

Player addresses are built in `public/js/player.js` (`FRAMES`, `native`, `youtube`). Page addresses, used by the
source link under Info, are built by `pageOf` in `public/js/app.js`. Links added by hand go in `data/extra-links.txt`.
Corrections go in `data/overrides.json`. Downloaded posts and search results stay in `data/raw/`, which is not committed.

## Level 1: system context

```mermaid
flowchart TB
  viewer["<b>Viewer</b><br/>[Person]<br/>Watches in a web browser"]:::person
  maint["<b>Maintainer</b><br/>[Person]<br/>Rebuilds listings, reviews changes"]:::person
  ocho["<b>OchoVision</b><br/>[Software system]<br/>Schedules and plays obscure sports"]:::web
  video["<b>Video sites</b><br/>[External]<br/>YouTube, Reddit, Imgur, VK Video,<br/>Internet Archive and others"]:::ext
  reddit["<b>Reddit archives</b><br/>[External]<br/>PullPush, Arctic Shift"]:::ext
  viewer -->|"browses the guide, picks videos"| ocho
  maint -->|"runs the pipeline, merges changes"| ocho
  ocho -->|"reads r/theocho posts from"| reddit
  ocho -->|"searches and checks videos on"| video
  viewer -->|"browser streams video directly from"| video
  classDef person fill:#0072B2,stroke:#000,color:#fff
  classDef web fill:#56B4E9,stroke:#000,color:#000
  classDef ext fill:#CC79A7,stroke:#000,color:#000
```

## Level 2: containers

```mermaid
flowchart TB
  viewer["<b>Viewer</b><br/>[Person]"]:::person
  maint["<b>Maintainer</b><br/>[Person]"]:::person
  subgraph sys["OchoVision"]
    page["<b>Web page</b><br/>[HTML, CSS, JavaScript modules]<br/>Schedule, guide, player"]:::web
    guide[("<b>guide.json</b><br/>[JSON file]<br/>Videos, sports, channels")]:::data
    pipe["<b>Listings pipeline</b><br/>[Python, yt-dlp]<br/>Fetch, verify, locate, build"]:::build
    raw[("<b>data/raw</b><br/>[JSON files, not committed]<br/>Cached replies")]:::data
    ci["<b>Release pipeline</b><br/>[GitLab CI]<br/>Tests, then publishes public/"]:::build
  end
  pages["<b>Cloudflare Pages</b><br/>[External]<br/>ochovision.pages.dev"]:::ext
  video["<b>Video sites</b><br/>[External]"]:::ext
  reddit["<b>Reddit archives</b><br/>[External]"]:::ext
  style sys fill:#fff,stroke:#000,color:#000
  viewer -->|"HTTPS"| pages
  pages -->|"serves"| page
  page -->|"fetches once at start"| guide
  page -->|"embeds or streams"| video
  maint -->|"runs refresh.sh"| pipe
  maint -->|"pushes to main"| ci
  ci -->|"deploys"| pages
  pipe -->|"writes"| guide
  pipe <-->|"reuses"| raw
  pipe -->|"reads posts"| reddit
  pipe -->|"searches, checks"| video
  classDef person fill:#0072B2,stroke:#000,color:#fff
  classDef web fill:#56B4E9,stroke:#000,color:#000
  classDef build fill:#009E73,stroke:#000,color:#000
  classDef data fill:#E69F00,stroke:#000,color:#000
  classDef ext fill:#CC79A7,stroke:#000,color:#000
```

The GitHub repository is a copy of the code. It runs tests and security scans and does not deploy. The `Dockerfile`
is an alternative host for the same files.

## Level 3: components of the web page

```mermaid
flowchart TB
  guide[("<b>guide.json</b>")]:::data
  store[("<b>localStorage</b><br/>Filters, volume, hidden videos")]:::data
  subgraph page["Web page"]
    app["<b>app.js</b><br/>Modes, input, guide grid, panels"]:::web
    filters["<b>filters.js</b><br/>Which videos are allowed"]:::web
    schedule["<b>schedule.js</b><br/>What is on, from the clock"]:::web
    player["<b>player.js</b><br/>One interface to every site"]:::web
    links["<b>links.js</b><br/>Permalinks"]:::web
    sat["<b>satellite.js</b><br/>Loading animation"]:::web
    muzak["<b>muzak.js</b><br/>Generated music"]:::web
  end
  hls["<b>hls.js</b><br/>[Vendored library]"]:::ext
  video["<b>Video sites</b>"]:::ext
  style page fill:#fff,stroke:#000,color:#000
  guide --> app
  app <--> store
  app --> filters
  app --> schedule
  app --> player
  app --> links
  app --> sat
  app --> muzak
  player -->|"Reddit streams"| hls
  hls --> video
  player -->|"video element or iframe"| video
  classDef web fill:#56B4E9,stroke:#000,color:#000
  classDef data fill:#E69F00,stroke:#000,color:#000
  classDef ext fill:#CC79A7,stroke:#000,color:#000
```

## Level 3: components of the pipeline

```mermaid
flowchart LR
  posts["<b>fetch.py, import_dump.py</b><br/>Collect posts"]:::build
  verify["<b>verify.py</b><br/>Playable? How long?"]:::build
  locate["<b>locate.py, vk_browser.py</b><br/>Find more footage"]:::build
  build["<b>build.py</b><br/>Rate, filter, write"]:::build
  classify["<b>classify.py, sports.txt</b><br/>Sport and rating rules"]:::build
  raw[("<b>data/raw</b>")]:::data
  over[("<b>overrides.json</b><br/>Manual corrections")]:::data
  guide[("<b>guide.json</b>")]:::data
  posts --> verify --> locate --> build --> guide
  posts & verify & locate <--> raw
  classify --> locate
  classify --> build
  over --> build
  classDef build fill:#009E73,stroke:#000,color:#000
  classDef data fill:#E69F00,stroke:#000,color:#000
```

C4 level 4 (code) is omitted. The modules are short enough to read.

## What happens when someone clicks a video in the guide

The handler is `choose` in `app.js`. A search result or a permalink skips the schedule and enters at `play` with offset 0.

```mermaid
%%{init: {"theme": "base", "themeVariables": {
  "actorBkg": "#56B4E9", "actorBorder": "#000000", "actorTextColor": "#000000", "actorLineColor": "#000000",
  "signalColor": "#000000", "signalTextColor": "#000000", "labelBoxBkgColor": "#E69F00", "labelBoxBorderColor": "#000000",
  "labelTextColor": "#000000", "loopTextColor": "#000000", "noteBkgColor": "#F0E442", "noteBorderColor": "#000000",
  "noteTextColor": "#000000", "activationBkgColor": "#009E73", "activationBorderColor": "#000000", "background": "#FFFFFF"}}}%%
sequenceDiagram
  autonumber
  actor V as Viewer
  participant A as app.js
  participant S as schedule.js
  participant P as player.js
  participant X as Video site
  V->>A: Click a cell, or press Enter on it
  A->>S: at(channel, slot)
  S-->>A: Programme
  alt Programme is on now
    A->>A: inStep(): same video, within 5 s of the clock?
    opt No
      A->>S: now(channel, time)
      S-->>A: Video and seconds elapsed
      A->>A: tune(), then play(video, offset)
    end
  else Programme is later
    A->>A: demand(): play its videos from the start, with a notice
  end
  A->>A: Ticker, CC state, satellite animation
  A->>P: load(video, offset, muted, live)
  P->>P: Stop the previous player, start a watchdog timer
  A->>A: setMode(tuned), show banner, mix(): set sound levels
  alt Reddit, Imgur, Wikimedia, or Internet Archive file
    P->>X: video element, or hls.js for Reddit
    X-->>P: playing
    P->>P: catchUp(): seek if more than 3 s behind the clock
    P-->>A: start: remove satellite
  else YouTube
    P->>X: IFrame API player with start = offset, muted
    alt Playback starts
      X-->>P: State: playing
      P->>P: catchUp()
      P-->>A: cover(null) after 5.2 s: remove satellite, restore sound
    else No playback within 5 s
      P-->>A: refused(offset)
      A-->>V: Link to youtube.com at the current second
      P->>X: Load again from 0
    end
  else Other sites
    P->>X: Sandboxed iframe with the offset in its address
    X-->>P: load event (Niconico: playing message)
    P-->>A: start: remove satellite
  end
  opt Video fails or the watchdog expires
    P-->>A: fail: skip this video for the session
    A->>A: advance(): next video, or stop after more than 6 failures in a row
  end
  X-->>P: Ended (for plain iframes, a timer based on length)
  P-->>A: end
  A->>A: advance(): next video, or rejoin the clock when the programme is over
```

## Design decisions

**The schedule is computed.** `schedule.js` seeds a random generator with the channel, the week and the filters.
Two viewers with the same filters and the same `guide.json` see the same programme without a server.

**VK Video.** `player.js` controls VK's player with the messages of its published interface. It follows the YouTube path
above, but the satellite clears once the video has moved 1.3 s. During an ad the mouse goes to VK's player so the ad can be
skipped. VK does not report the end of a video before starting another, so the page moves on when 0.4 s are left.

**Static.** "Remove satellite" in the diagram means 300 ms of static, then the picture. It is skipped for people who ask
their system for reduced motion.

**Muted until visible.** YouTube and VK videos load muted behind the satellite animation. The music plays meanwhile. YouTube
draws its title over the first five seconds of playback, and the animation covers that.

**YouTube start times.** The page passes the offset as `start`, the embedded player's equivalent of `t` in a
youtube.com link. In tests on one network in December 2026, YouTube's server refused embedded players any video data
past the first 60 seconds, for every variant of the embed address, while youtube.com played the same video from the
same second. A few loads out of about thirty were
accepted, and those started within four seconds. The cause is not known. Reloading the player did not help in five tests.
A clip that
starts from 0 is cut off at the same point; the page asks once more, then offers the youtube.com
link from that second and moves to the next video after 15 seconds. YouTube forbids showing youtube.com/watch pages
inside another site (`X-Frame-Options`), so that link has to open YouTube itself.
When joining partway, the page tries once, then plays the opening and offers the youtube.com link.

**Captions.** The CC button controls YouTube only. Other embedded players do not let the page switch captions.

## Security

Titles and IDs come from strangers, so they are treated as untrusted. The page inserts them as text, never as HTML. A
Content Security Policy allows scripts from this site and `www.youtube.com` only. The pipeline checks the format of
every ID and opens only HTTPS addresses. Findings and accepted risks are in
[docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md).
