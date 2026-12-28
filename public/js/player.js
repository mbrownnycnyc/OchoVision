// One interface over every place a clip can live. All players report the same three things:
// it started, it ended, it failed. Nothing is re-hosted; each clip streams from its source.

let ytReady;
function youtubeApi() {
  ytReady ??= new Promise((ok, no) => {
    window.onYouTubeIframeAPIReady = () => ok(window.YT);
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { ytReady = null; no(new Error('YouTube did not load')); };
    document.head.append(s);
  });
  return ytReady;
}

// ms each player's own overlay takes to clear once a video is rolling. VK is timed by the video's own clock, because it
// says "started" before a slow video moves, and so is PeerTube; their figures here are only for when that clock stays silent.
const VEIL = { y: 5200, v: 12000, p: 30000 };
// Bilibili's player tells the page nothing. Its pictures appeared 0.8 to 4 s after its page had loaded, mostly near 2.
const BILI = { shown: 5000, lag: 2000 };
const VK_CLEAR = 1.3;                   // seconds of moving picture after which VK's controls are gone
const PT_CLEAR = 0.4;                   // PeerTube shows none, so this only makes sure that the picture moves

/** Players that say when their picture is clean. The TV keeps its satellite screen up, and them silent, until then. */
export const veils = (item) => item.p in VEIL;

const FRAMES = {
  d: (id, at, muted) => `https://geo.dailymotion.com/player.html?video=${id}&startTime=${at}&mute=${muted}&autoplay=true`,
  v: (id, at) => { const [o, i] = id.split('_'); return `https://vkvideo.ru/video_ext.php?oid=${o}&id=${i}&hd=2&autoplay=1&js_api=1&t=${at}s`; },
  m: (id, at, muted) => `https://player.vimeo.com/video/${id}?autoplay=1&muted=${muted ? 1 : 0}#t=${at}s`,
  s: (id, at, muted) => `https://streamable.com/e/${id}?autoplay=1&muted=${muted ? 1 : 0}`,
  a: (id, at) => `https://archive.org/embed/${id}?autoplay=1&start=${at}`,
  b: (id, at, muted) => `https://player.bilibili.com/player.html?bvid=${id}&autoplay=1&danmaku=0&muted=${muted ? 1 : 0}&t=${at}`,
  n: (id, at) => `https://embed.nicovideo.jp/watch/${id}?jsapi=1&playerId=1&from=${at}`,
  p: (id, at) => { const [host, v] = id.split('/'); return `https://${host}/videos/embed/${v}?autoplay=1&muted=0&start=${at}s&api=1&controls=0&controlBar=0&title=0&warningTitle=0&peertubeLink=0`; },
  t: (id, at) => `https://rutube.ru/play/embed/${id}?t=${at}`,
};

/** Clips we can play as plain video files, with full control. */
export const isNative = (x) => 'rwi'.includes(x.p) || (x.p === 'a' && !!x.f);

/** Players with no way to start silently, so they must not run in the guide's preview window. */
export const cannotMute = (item) => 'at'.includes(item.p) && !isNative(item);

export class Player {
  constructor(mount, on) {
    this.mount = mount;
    this.on = on;                    // { start, end, fail, cover, covered, refused, cut }
    this.captions = false;
    this.pip = false;
    this.volume = 0.7;
    this.muted = true;
    this.token = 0;
  }

  stop() {
    this.token += 1;
    clearTimeout(this.watchdog);
    clearTimeout(this.endTimer);
    this.hls?.destroy(); this.hls = null;
    try { this.yt?.destroy(); } catch { /* already gone */ }
    this.yt = null; this.vk = null; this.held = null;
    if (this.video) { this.video.pause(); this.video.removeAttribute('src'); this.video.load(); this.video = null; }
    if (this.onMessage) { window.removeEventListener('message', this.onMessage); this.onMessage = null; }
    this.frame = null;
    clearTimeout(this.wakeTimer); clearTimeout(this.coverTimer); clearTimeout(this.stall);
    this.mount.classList.remove('handsoff', 'awake', 'bars');
    this.mount.replaceChildren();
  }

  /** Seconds into the clip. Plain embeds do not say, so for those it is worked out from the clock. */
  position() {
    if (this.video) return this.video.currentTime;
    if (this.yt) return this.yt.getCurrentTime?.() || 0;
    if (this.vk) return this.vk.time;
    return this.held ?? this.at + Math.max(0, Date.now() - this.since) / 1000;
  }

  /** 0 to 1: how close this clip is to showing a picture. Measured where the player tells us, estimated where not. */
  readiness() {
    const v = this.video;
    if (v) {
      const n = v.buffered.length;
      return n ? Math.min(1, 0.25 + 0.75 * (Math.max(0, v.buffered.end(n - 1) - v.currentTime) / 4)) : v.readyState ? 0.25 : 0.1;
    }
    const waited = (Date.now() - this.since) / 1000 || 0;
    if (this.frame) return 0.9 * (1 - Math.exp(-waited / 3));
    if (this.vk) return this.rolling ? 0.9 : 0.8 * (1 - Math.exp(-waited / 4));
    const s = this.yt?.getPlayerState?.();
    if (s === 1) return 0.5 + 0.5 * Math.min(1, (Date.now() - (this.rolling || Date.now())) / VEIL.y);   // playing, veil still up
    return s === 3 ? 0.45 : s === undefined ? 0.1 : 0.25;
  }

  /** Live TV does not wait for buffering: once a clip starts, jump to where the broadcast has got to. */
  catchUp(again = false) {
    if (!this.live || (this.caught && !again)) return;
    this.caught = true;
    // Buffering for the jump costs a few seconds itself, so look once more.
    if (!again) { const t = this.token; setTimeout(() => { if (t === this.token) this.catchUp(true); }, 2500); }
    if (again && (this.video?.paused || this.paused())) return;      // paused on purpose
    const due = Math.min(this.live.offset + (Date.now() - this.live.asked) / 1000, this.item.d - 1);
    if (Math.abs(this.position() - due) < 3) return;
    if (this.video) this.video.currentTime = due; else if (this.yt) this.yt.seekTo(due, true); else this.vk?.send('seek', { time: due });
  }

  /** Plays an item from `offset` seconds; `live` keeps it in step with the schedule. A clip that has not started in 12 s counts as failed. */
  load(item, offset, muted, live = null, run = { tries: 0, top: false }) {
    this.stop();
    const token = this.token;
    this.fromTop = run.top;
    const mine = (fn) => (...a) => { if (token === this.token) fn(...a); };
    this.item = item;
    this.muted = muted;
    this.live = live && { offset, asked: Date.now(), ...live };
    this.caught = false;
    this.rolling = 0;
    const mark = this.live;
    const fail = mine((error) => {
      // YouTube's server refuses most loads of its embedded player anything past the first minute. A load it accepts
      // starts within four seconds, and asking again rarely helps. So a clip that froze on the way gets one more try,
      // and one that would not start partway plays its opening. The page offers youtube.com, which honours the time.
      if (item.p === 'y' && !error && !run.top) {
        const at = mark ? mark.offset + (Date.now() - mark.asked) / 1000 : Math.max(offset, this.position());
        if (at >= 1 && at < item.d - 1) {
          if (run.tries < 1 && (run.began || offset < 1)) { this.load(item, at, this.muted, mark && {}, { ...run, tries: run.tries + 1, began: true }); return; }
          if (!run.began) { this.on.refused(at); this.load(item, 0, this.muted, null, { ...run, top: true }); return; }
          this.stop();
          this.on.cut(at);
          return;
        }
      }
      this.stop();
      this.on.fail(item);
    });
    this.giveUp = fail;
    const start = mine(() => { clearTimeout(this.watchdog); this.catchUp(); this.on.start(item); });
    const end = mine(() => this.on.end(item));
    this.watchdog = setTimeout(fail, 'vap'.includes(item.p) ? 25000 : item.p === 'y' && offset >= 1 ? 5000 : 12000);     // slow starters
    const at = Math.floor(offset);
    this.at = at; this.since = Date.now();
    if (isNative(item)) this.native(item, at, start, end, fail);
    else if (item.p === 'y') this.youtube(item, at, start, end, fail, mine);
    else if (item.p === 'v') this.vkvideo(item, at, start, end, fail, mine);
    else if (item.p === 'p') this.peertube(item, at, start, end, mine);
    else this.embed(item, at, start, end);
  }

  native(item, at, start, end, fail) {
    const v = document.createElement('video');
    v.playsInline = true; v.disablePictureInPicture = !this.pip; v.autoplay = true; v.muted = this.muted; v.volume = this.volume;
    this.video = v;
    this.mount.append(v);
    v.addEventListener('playing', start);
    v.addEventListener('ended', end);
    const url = `https://v.redd.it/${item.v}/HLSPlaylist.m3u8`;
    if (item.p !== 'r') {
      v.addEventListener('error', fail);
      v.addEventListener('loadedmetadata', () => { v.currentTime = at; }, { once: true });
      v.src = item.p === 'a' ? `https://archive.org/download/${encodeURIComponent(item.v)}/${encodeURIComponent(item.f)}` : item.p === 'i' ? `https://i.imgur.com/${item.v}.mp4` : `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(item.v)}`;
    } else if (window.Hls?.isSupported()) {
      this.hls = new window.Hls({ startPosition: at, maxBufferLength: 20 });
      this.hls.on(window.Hls.Events.ERROR, (_, d) => { if (d.fatal) fail(); });
      this.hls.loadSource(url);
      this.hls.attachMedia(v);
    } else {
      v.addEventListener('error', fail);
      v.addEventListener('loadedmetadata', () => { v.currentTime = at; }, { once: true });
      v.src = url;
    }
    const go = () => v.play().catch((e) => {
      // Only a real autoplay refusal means "mute me". Attaching the stream also cancels a pending
      // play(), which is harmless: the canplay handler below asks again.
      if (e.name !== 'NotAllowedError' || v.muted) return;
      v.muted = true;
      v.play().catch(() => {});
      const unmute = () => { if (this.video === v) v.muted = this.muted; };
      window.addEventListener('pointerdown', unmute, { once: true });
      window.addEventListener('keydown', unmute, { once: true });
    });
    v.addEventListener('canplay', () => { if (v.paused) go(); }, { once: true });
    go();
  }

  async youtube(item, at, start, end, fail, mine) {
    let YT;
    try { YT = await youtubeApi(); } catch { fail(); return; }
    mine(() => {
      const div = document.createElement('div');
      // The mouse never reaches YouTube's player, except through wake(). That keeps its hover overlay away, and Firefox's
      // picture-in-picture button, which would stay on screen if the mouse were cut off after it had appeared.
      this.mount.classList.add('handsoff');
      this.mount.append(div);
      this.yt = new YT.Player(div, {
        host: 'https://www.youtube.com',
        videoId: item.v,
        playerVars: { autoplay: 1, controls: 0, fs: 0, disablekb: 1, start: at, rel: 0, playsinline: 1, iv_load_policy: 3, mute: this.muted ? 1 : 0, cc_load_policy: this.captions ? 1 : 0, origin: location.origin },
        events: {
          onReady: mine((e) => { this.apply(); e.target.playVideo(); }),
          onApiChange: mine(() => this.subtitle()),
          onStateChange: mine((e) => {
            this.curtain(e.data);
            if (e.data === 1) start();
            if (e.data === 0) end();
          }),
          onError: (e) => fail(e.data !== 5),          // 5 is what a refused load ends in; the others mean removed or not embeddable
        },
      });
    })();
  }

  /** VK's player, through the messages of its published interface (vk.com/js/api/videoplayer.js). */
  vkvideo(item, at, start, end, fail, mine) {
    const f = this.iframe(item, at);
    const send = (method, more) => f.contentWindow?.postMessage({ method, ...more }, 'https://vkvideo.ru');
    const vk = this.vk = { send, time: at, from: at, state: '', ready: false };
    this.mount.classList.add('handsoff');                   // its controls appear when the mouse does
    this.onMessage = mine((e) => {
      if (e.source !== f.contentWindow || e.origin !== 'https://vkvideo.ru' || !e.data?.event) return;
      const { event, time, duration } = e.data;
      if (vk.state && typeof time === 'number') {
        this.moved(time, event === 'timeupdate', VK_CLEAR);
      }
      // At the end VK counts down to a video of its own choosing instead of reporting the end, so leave just before.
      if (vk.state && (event === 'inited' || (event === 'timeupdate' && duration > 1 && time >= duration - 0.4))) { end(); return; }
      if (event === 'inited') { vk.ready = true; this.apply(); }
      else if (event === 'started' || event === 'resumed') { vk.state = 'playing'; vk.from = vk.time; this.apply(); this.curtain(1); start(); }
      else if (event === 'paused') { vk.state = 'paused'; this.curtain(2); }
      else if (event === 'ended') end();
      else if (event === 'error') fail(true);
      else if (event === 'adStarted') { clearTimeout(this.watchdog); this.wake(null); }      // an ad has to be seen, and skippable
      else if (event === 'adCompleted') { this.mount.classList.remove('awake'); this.on.cover('static'); this.watchdog = setTimeout(fail, 25000); if (vk.state === 'playing') this.curtain(1); }
      else if (event === 'autoplaySoundProhibited') {
        const again = mine(() => this.apply());
        window.addEventListener('pointerdown', again, { once: true });
        window.addEventListener('keydown', again, { once: true });
      }
    });
    window.addEventListener('message', this.onMessage);
    f.addEventListener('load', () => send('init'));
    this.mount.append(f);
  }

  /** PeerTube's player, through its published embed API. Its messages are those of the jschannel library, as JSON text. */
  peertube(item, at, start, end, mine) {
    const f = this.iframe(item, at);
    const host = new URL(f.src).origin;
    let id = 0;
    const post = (method, params) => f.contentWindow?.postMessage(JSON.stringify({ id: ++id, method: `peertube::${method}`, params }), host);
    // Answers to the same orders as VK's player. It has no mute, only a volume.
    const send = (method, more) => {
      if (method === 'seek') post('seek', more.time);
      else if (method === 'play' || method === 'pause') post(method);
      else if (method === 'set_volume') post('setVolume', this.muted ? 0 : more.volume);
    };
    const pt = this.vk = { send, time: at, from: at, state: '', ready: false };
    this.mount.classList.add('handsoff');
    this.onMessage = mine((e) => {
      if (e.source !== f.contentWindow || e.origin !== host || typeof e.data !== 'string') return;
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      const what = m?.method, p = m?.params;
      if (what === 'peertube::__ready' && p?.type === 'publish-request') {
        f.contentWindow.postMessage(JSON.stringify({ method: what, params: { type: 'publish-reply', publish: [] } }), host);
      } else if (what === 'peertube::ready') { pt.ready = true; this.apply(); }
      else if (what === 'peertube::playbackStatusUpdate' && typeof p?.position === 'number') {
        this.moved(p.position, true, PT_CLEAR);
        if (!pt.began && pt.state === 'playing' && pt.time > pt.from) { pt.began = true; start(); }      // until then the watchdog may still give up
      }
      else if (what === 'peertube::playbackStatusChange') {
        pt.ready = true;
        if (p === 'playing') { pt.state = p; pt.from = pt.time; this.apply(); this.curtain(1); }
        else if (p === 'paused') { pt.state = p; this.curtain(2); }
        else if (p === 'ended') end();
      }
    });
    window.addEventListener('message', this.onMessage);
    this.mount.append(f);
  }

  /** The clip's own clock says `time`. Once it has run for `clear` seconds there is a clean picture. */
  moved(time, running, clear) {
    const vk = this.vk;
    if (!running || Math.abs(time - vk.time) > 1) vk.from = time;      // a jump: count afresh
    vk.time = time;
    if (vk.state === 'playing' && running && time - vk.from >= clear && this.on.covered()) { clearTimeout(this.coverTimer); this.on.cover(null); }
  }

  iframe(item, at) {
    const f = document.createElement('iframe');
    f.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.title = item.t;
    f.sandbox = 'allow-scripts allow-same-origin allow-popups allow-presentation';   // no redirecting our page
    f.src = FRAMES[item.p](item.v, at, this.muted);
    return f;
  }

  embed(item, at, start, end) {
    // These players do not report back reliably, so the clock decides when they are done.
    const f = this.iframe(item, at);
    if (item.p === 'n') this.niconico(f, start, end); else if (item.p === 'b') this.bilibili(f, start, end); else f.addEventListener('load', start, { once: true });
    this.frame = f;
    this.mount.append(f);
    if (item.p !== 'b') this.endTimer = setTimeout(end, (item.d - at + 8) * 1000);
  }

  /** Bilibili keeps its title and controls on screen for the whole clip and takes no orders. The "bars" style makes its
   *  frame taller than the screen, which puts them out of sight. The satellite hides the loading screen by the clock. */
  bilibili(f, start, end) {
    this.mount.classList.add('handsoff', 'bars');
    f.addEventListener('load', () => {                      // again whenever setAudio() reopens it
      clearTimeout(this.coverTimer); clearTimeout(this.endTimer);
      this.since = Date.now() + BILI.lag;
      this.coverTimer = setTimeout(start, BILI.shown);
      this.endTimer = setTimeout(end, (this.item.d - this.at + 1) * 1000);      // before its "play again" screen
    });
  }

  niconico(f, start, end) {
    // Niconico ignores autoplay in the address; its message API does play, and says when it ends.
    const host = 'https://embed.nicovideo.jp';
    const send = (eventName, data) => f.contentWindow?.postMessage({ eventName, playerId: '1', sourceConnectorType: 1, data }, host);
    this.sendNico = send;
    this.onMessage = (e) => {
      if (e.origin !== host || e.source !== f.contentWindow) return;
      if (e.data?.eventName === 'loadComplete') { send('mute', { mute: this.muted }); send('play'); }
      if (e.data?.eventName !== 'playerStatusChange') return;
      if (e.data.data?.playerStatus === 2) start();
      if (e.data.data?.playerStatus === 4) end();
    };
    window.addEventListener('message', this.onMessage);
  }

  /** YouTube lays its title and logo over the picture while it loads, stalls or is paused, and for about
   *  five seconds after. VK does the same with its controls for about a second. No setting stops that, so ask the TV to show static or a pause card meanwhile. */
  curtain(state) {
    if (this.blinking || this.mount.classList.contains('awake')) return;
    clearTimeout(this.coverTimer); clearTimeout(this.stall);
    const token = this.token;
    const later = (ms, what) => { this.coverTimer = setTimeout(() => { if (token === this.token) this.on.cover(what); }, ms); };
    if (state === 1) { if (this.on.covered()) { this.on.cover('static'); this.rolling = Date.now(); later(VEIL[this.item.p], null); } }
    else if (state === 2) this.on.cover('pause');
    else if (state === 3) { later(400, 'static'); this.stall = setTimeout(() => { if (token === this.token) this.giveUp(); }, 6000); }
  }

  /** Closed captions. Only YouTube's player lets a page switch them; it shows them if the video has any. */
  setCaptions(on) { this.captions = on; this.subtitle(); }
  subtitle() {
    if (!this.yt?.loadModule) return;
    if (!this.captions) { this.yt.unloadModule('captions'); return; }
    this.yt.loadModule('captions');
    const tracks = this.yt.getOption?.('captions', 'tracklist') || [];
    if (!tracks.length || this.yt.getOption('captions', 'track')?.languageCode) return;
    const mine = (navigator.language || 'en').slice(0, 2);
    this.yt.setOption('captions', 'track', { languageCode: (tracks.find((t) => t.languageCode?.startsWith(mine)) || tracks[0]).languageCode });
  }

  paused() { return this.held != null || (this.video ? this.video.paused && !this.video.ended : this.vk ? this.vk.state === 'paused' : this.yt?.getPlayerState?.() === 2); }

  /** Pause or carry on. False if this source's player takes no orders. */
  toggle() {
    const p = this.paused();
    if (this.video) { if (p) { this.video.play(); this.on.cover(null); } else { this.video.pause(); this.on.cover('pause'); } return true; }
    if (this.vk) { if (this.vk.state) this.vk.send(p ? 'play' : 'pause'); return !!this.vk.state; }
    if (this.item?.p === 'b') {         // cannot be told to pause, so close it and open it again at the same point
      const at = this.position();
      if (p) { this.on.cover('static'); this.load(this.item, at, this.muted); } else { this.stop(); this.held = at; this.on.cover('pause'); }
      return true;
    }
    if (!this.yt?.pauseVideo) return false;
    if (p) this.yt.playVideo(); else this.yt.pauseVideo();
    return true;
  }

  /** Hands the mouse to the player itself for a while, or until told otherwise: ads, captions, quality. */
  wake(ms = 20000) {
    clearTimeout(this.coverTimer); this.on.cover(null);
    this.mount.classList.add('awake');
    clearTimeout(this.wakeTimer);
    if (ms) this.wakeTimer = setTimeout(() => this.mount.classList.remove('awake'), ms);
  }

  /** Firefox pops out whatever is playing the instant its tab is hidden, so be paused for that instant. */
  blink() {
    const yt = this.yt;
    if (!('mozHasAudio' in HTMLMediaElement.prototype || 'mozHasAudio' in HTMLVideoElement.prototype) || yt?.getPlayerState?.() !== 1) return;
    this.blinking = true;
    yt.pauseVideo();
    setTimeout(() => { if (this.yt === yt) yt.playVideo(); setTimeout(() => { this.blinking = false; }, 500); }, 350);
  }

  setAudio(volume, muted) {
    const was = this.muted;
    this.volume = volume; this.muted = muted;
    this.apply();
    if (!this.frame || was === muted) return;
    if (this.item.p === 'n') { this.sendNico?.('mute', { mute: muted }); return; }
    // A plain embed takes its mute state from its address only, so reopen it at the same point.
    const at = Math.floor(this.position());
    if (this.item.p === 'b') { this.at = at; this.since = Date.now(); this.on.cover('static'); }
    this.frame.src = FRAMES[this.item.p](this.item.v, at, muted);
  }

  apply() {
    if (this.video) { this.video.volume = this.volume; this.video.muted = this.muted; }
    if (this.vk?.ready) { this.vk.send('set_volume', { volume: this.volume }); this.vk.send(this.muted ? 'mute' : 'unmute'); }
    if (this.yt?.setVolume) {
      this.yt.setVolume(this.volume * 100);
      if (this.muted) this.yt.mute(); else this.yt.unMute();
      this.subtitle();                  // YouTube turns captions on by itself when a video starts muted
    }
  }
}
