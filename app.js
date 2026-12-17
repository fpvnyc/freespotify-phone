/* FreeSpotify - phone web front end.
 *
 * Plays through YouTube's official IFrame player, which stays visible at all
 * times. Search goes through the YouTube Data API and is cached, because the
 * free quota is 10,000 units a day and one search costs 101 of them. Playlists,
 * likes, history and the queue live in localStorage on this phone.
 */
'use strict';

const CFG = Object.assign({ apiKey: '', results: 20, cacheDays: 30 },
                          window.FS_CONFIG || {});

/* ------------------------------------------------------------- helpers -- */
const $  = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const el = (t, c, h) => { const n = document.createElement(t); if (c) n.className = c;
                          if (h !== undefined) n.innerHTML = h; return n; };
const esc = s => String(s == null ? '' : s)
  .replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const mmss = s => { s = Math.max(0, Math.floor(s || 0));
                    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const thumb = v => 'https://i.ytimg.com/vi/' + v + '/mqdefault.jpg';

/* Served from localhost, YouTube refuses to embed a lot of videos that embed
   perfectly well from a real domain - it returns the same 101/150 as a genuine
   block. So while testing locally the skip still happens, but it is not written
   down, or the Unplayable list would fill up with songs that are fine. */
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|.*\.local)$/i.test(location.hostname);

/* Pacific date - the YouTube quota resets at midnight Pacific, not local. */
const quotaDay = () => new Date().toLocaleDateString('en-CA',
  { timeZone: 'America/Los_Angeles' });

let toastT;
function toast(msg, ms) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), ms || 2200);
}
function busy(on, msg) {
  $('#status').innerHTML = on ? '<span class="spin"></span>' + esc(msg || 'Working...') : '';
}

/* --------------------------------------------------------------- store -- */
/* Every key is namespaced so nothing else on the origin can collide with it. */
const DB = {
  get(k, dflt) {
    try { const raw = localStorage.getItem('fs.' + k);
          return raw === null ? dflt : JSON.parse(raw); }
    catch (e) { return dflt; }
  },
  set(k, v) {
    try { localStorage.setItem('fs.' + k, JSON.stringify(v)); return true; }
    catch (e) { toast('Phone storage is full'); return false; }
  },
  del(k) { try { localStorage.removeItem('fs.' + k); } catch (e) {} },
  keys() {
    const out = [];
    try { for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.indexOf('fs.') === 0) out.push(k.slice(3)); } } catch (e) {}
    return out;
  }
};

/* ---------------------------------------------------------------- state -- */
const S = {
  seeds: {},            // playlists as shipped, from data/playlists.json
  edits: DB.get('edits', { add: {}, rm: {}, make: {}, del: [] }),
  likes: DB.get('likes', []),            // newest first, full song objects
  hist:  DB.get('hist', []),             // newest first, capped
  blocked: DB.get('blocked', {}),        // videoId -> reason
  prefs: DB.get('prefs', { shuffle: false, repeat: 'off' }),
  queue: [], qi: -1, label: '',
  bag: [], bagAt: 0,                     // shuffle order
  playing: false, ready: false, sheet: false,
  view: 'home', viewArg: null,
  pending: null,                         // song waiting for the player to load
  restore: false,                        // cold open: arm the player, do not play
  skips: 0,                              // unplayable videos in a row
  ad: false,                             // a YouTube ad is on screen
  query: '', lastResults: null, lastAt: 0
};
{
  const q = DB.get('queue', null);
  if (q && Array.isArray(q.q)) { S.queue = q.q; S.qi = q.i; S.label = q.label || ''; }
}
const saveQueue = () => DB.set('queue', { q: S.queue, i: S.qi, label: S.label });
const savePrefs = () => DB.set('prefs', S.prefs);

/* --------------------------------------------------------- playlists -- */
/* The five playlists ship read-only in data/playlists.json. Everything you do
 * on the phone is kept as a separate overlay, so re-publishing the site with a
 * fresh export never wipes your edits. */
function playlists() {
  const out = {};
  Object.keys(S.seeds).forEach(name => {
    if (S.edits.del.indexOf(name) >= 0) return;
    const rm = S.edits.rm[name] || [];
    const songs = S.seeds[name].filter(s => rm.indexOf(s.v) < 0);
    (S.edits.add[name] || []).forEach(s => {
      if (!songs.some(x => x.v === s.v)) songs.push(s);
    });
    out[name] = songs;
  });
  Object.keys(S.edits.make).forEach(name => { out[name] = S.edits.make[name].slice(); });
  return out;
}
const saveEdits = () => DB.set('edits', S.edits);

function addTo(name, songs) {
  const own = Object.prototype.hasOwnProperty.call(S.edits.make, name);
  const bucket = own ? S.edits.make : S.edits.add;
  if (!bucket[name]) bucket[name] = [];
  const have = new Set((playlists()[name] || []).map(s => s.v));
  let n = 0;
  songs.forEach(s => {
    if (have.has(s.v)) return;
    have.add(s.v);
    bucket[name].push(trim(s));
    if (!own && S.edits.rm[name]) {               // re-adding something removed
      S.edits.rm[name] = S.edits.rm[name].filter(v => v !== s.v);
    }
    n++;
  });
  saveEdits();
  toast(n ? 'Added ' + n + ' to ' + name : 'Already in ' + name);
  if (S.view === 'playlist' || S.view === 'library' || S.view === 'home') draw();
}
function removeFrom(name, v) {
  if (Object.prototype.hasOwnProperty.call(S.edits.make, name)) {
    S.edits.make[name] = S.edits.make[name].filter(s => s.v !== v);
  } else {
    if (!S.edits.rm[name]) S.edits.rm[name] = [];
    if (S.edits.rm[name].indexOf(v) < 0) S.edits.rm[name].push(v);
    if (S.edits.add[name]) S.edits.add[name] = S.edits.add[name].filter(s => s.v !== v);
  }
  saveEdits(); toast('Removed'); draw();
}
/* The export contract, enforced again on anything saved from a search. */
const trim = s => ({ v: s.v, t: s.t || '', a: s.a || '', d: s.d || 0 });

/* ----------------------------------------------------------- likes etc -- */
const isLiked = v => S.likes.some(s => s.v === v);
function toggleLike(song) {
  if (!song) return;
  if (isLiked(song.v)) { S.likes = S.likes.filter(s => s.v !== song.v); toast('Unliked'); }
  else { S.likes.unshift(trim(song)); toast('Liked'); }
  DB.set('likes', S.likes);
  syncNow();
  if (S.view === 'liked') draw();
}
function pushHistory(song) {
  if (!song) return;
  if (S.hist.length && S.hist[0].v === song.v) return;
  S.hist.unshift(Object.assign(trim(song), { at: Date.now() }));
  if (S.hist.length > 200) S.hist.length = 200;
  DB.set('hist', S.hist);
}
function markBlocked(song, reason) {
  if (!song || LOCAL) return;
  S.blocked[song.v] = { t: song.t, a: song.a, why: reason, at: Date.now() };
  DB.set('blocked', S.blocked);
}

/* =======================================================================
   The player
   ======================================================================= */
let YTP = null;                      // the YT.Player instance
let tickT = null;

function loadAPI() {
  if (window.YT && window.YT.Player) return makePlayer();
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(s);
}
window.onYouTubeIframeAPIReady = () => makePlayer();

function makePlayer() {
  if (YTP) return;
  YTP = new YT.Player('ytplayer', {
    width: '100%', height: '100%',
    playerVars: {
      playsinline: 1,            // keeps iOS from taking over the whole screen
      rel: 0, fs: 1, origin: location.origin, enablejsapi: 1
    },
    events: {
      onReady: () => {
        S.ready = true;
        if (S.pending) { const p = S.pending; S.pending = null; cue(p); }
      },
      onStateChange: onState,
      onError: onError
    }
  });
}

function onState(e) {
  const st = e.data;
  if (st === YT.PlayerState.PLAYING) {
    S.playing = true; syncPlay(); busy(false);
    S.skips = 0;                       // something played, so the run is broken
    const cur = current();
    if (cur) pushHistory(cur);
  } else if (st === YT.PlayerState.PAUSED) {
    S.playing = false; syncPlay();
  } else if (st === YT.PlayerState.ENDED) {
    S.playing = false; syncPlay(); next(true);
  } else if (st === YT.PlayerState.BUFFERING) {
    busy(true, 'Buffering');
  }
}

/* 101 and 150 both mean the uploader does not allow the video off YouTube.
 * 100 means gone or private, 5 means the embed cannot play it here, 2 means a
 * bad video id. All of them are "skip it and say so". */
function onError(e) {
  const song = current();
  S.ad = false;
  const why = ({ 2: 'bad video id', 5: 'player cannot play it',
                 100: 'deleted or private', 101: 'embedding blocked',
                 150: 'embedding blocked' })[e.data] || ('error ' + e.data);
  busy(false);
  if (song) {
    markBlocked(song, why);
    toast('Skipped "' + (song.t || song.v) + '" - ' + why +
          (LOCAL ? ' (localhost often reports this wrongly)' : ''), 3200);
  }
  /* Stop rather than race through a whole playlist of dead videos. */
  S.skips = (S.skips || 0) + 1;
  if (S.skips >= 5) {
    S.skips = 0; S.playing = false; syncPlay();
    toast('Stopped - 5 in a row would not play. See Library \u2192 Unplayable.', 4500);
    return;
  }
  if (S.queue.length > 1) next(true, true);
  else { S.playing = false; syncPlay(); }
}

function current() { return S.queue[S.qi] || null; }

function cue(song) {
  if (!song || !song.v) return;
  if (!S.ready || !YTP) { S.pending = song; loadAPI(); return; }
  // On a cold open we only arm the player with where you left off. Starting the
  // music by itself would be rude, and iOS blocks it without a tap anyway.
  S.ad = false;
  const restore = S.restore; S.restore = false;
  if (!restore) busy(true, 'Loading');
  try {
    if (restore) YTP.cueVideoById(song.v);
    else YTP.loadVideoById(song.v);
  } catch (err) { S.pending = song; }
  syncNow();
}

/* --------------------------------------------------------- transport -- */
function playList(songs, i, label) {
  if (!songs || !songs.length) return;
  S.queue = songs.map(trim); S.qi = Math.max(0, i || 0); S.label = label || '';
  newBag();
  saveQueue();
  document.body.classList.add('playing');
  $('#yt').classList.remove('hidden');
  measureDock();
  cue(current());
  markRows();
}
function newBag() {
  S.bag = S.queue.map((_, i) => i);
  for (let i = S.bag.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [S.bag[i], S.bag[j]] = [S.bag[j], S.bag[i]];
  }
  S.bagAt = Math.max(0, S.bag.indexOf(S.qi));
}
function next(auto, forceAdvance) {
  if (!S.queue.length) return;
  if (S.prefs.repeat === 'one' && auto && !forceAdvance) {
    try { YTP.seekTo(0, true); YTP.playVideo(); } catch (e) {}
    return;
  }
  let i;
  if (S.prefs.shuffle) {
    if (!S.bag.length) newBag();
    S.bagAt++;
    if (S.bagAt >= S.bag.length) {
      if (S.prefs.repeat === 'all' || !auto) { newBag(); S.bagAt = 0; }
      else { S.playing = false; syncPlay(); return; }
    }
    i = S.bag[S.bagAt];
  } else {
    i = S.qi + 1;
    if (i >= S.queue.length) {
      if (S.prefs.repeat === 'all' || !auto) i = 0;
      else { S.playing = false; syncPlay(); return; }
    }
  }
  S.qi = i; saveQueue(); cue(current()); markRows();
}
function prev() {
  let t = 0;
  try { t = YTP.getCurrentTime() || 0; } catch (e) {}
  if (t > 4) { try { YTP.seekTo(0, true); } catch (e) {} return; }
  if (!S.queue.length) return;
  let i;
  if (S.prefs.shuffle) { S.bagAt = Math.max(0, S.bagAt - 1); i = S.bag[S.bagAt]; }
  else i = S.qi > 0 ? S.qi - 1 : S.queue.length - 1;
  S.qi = i; saveQueue(); cue(current()); markRows();
}
function togglePlay() {
  if (!S.queue.length) return;
  try {
    if (S.playing || S.ad) { YTP.pauseVideo(); S.playing = false; syncPlay(); return; }
    /* Genuinely unstarted - nothing has been loaded into the player yet. During
       an ad the state looks the same, which is why S.ad is checked first. */
    if (YTP.getPlayerState() === -1 && !(YTP.getCurrentTime() > 0)) cue(current());
    else YTP.playVideo();
  } catch (e) { cue(current()); }
}
function enqueue(songs, nextUp) {
  const add = songs.map(trim);
  if (!S.queue.length) return playList(add, 0, 'queue');
  if (nextUp) S.queue.splice(S.qi + 1, 0, ...add);
  else S.queue.push(...add);
  newBag(); saveQueue();
  toast(nextUp ? 'Playing next' : 'Added ' + add.length + ' to queue');
  if (S.view === 'queue') draw();
}

/* =======================================================================
   Player chrome
   ======================================================================= */
function syncPlay() {
  const ico = S.playing ? '&#10073;&#10073;' : '&#9654;';
  $('#play').innerHTML = ico;
  $('#sh-play').innerHTML = ico;
}
function syncNow() {
  const t = current();
  const title = t ? (t.t || t.v) : 'Nothing playing';
  $('#np-title').textContent = title;
  $('#np-artist').textContent = t ? (t.a || '') : '';
  $('#sh-title').textContent = title;
  $('#sh-artist').textContent = t ? (t.a || '') : '';
  const liked = t && isLiked(t.v);
  $('#np-like').classList.toggle('on', !!liked);
  $('#sh-like').classList.toggle('on', !!liked);
  $('#sh-like').innerHTML = (liked ? '&#9829;' : '&#9825;') + ' Like';
  $('#sh-shuffle').classList.toggle('on', S.prefs.shuffle);
  $('#sh-repeat').classList.toggle('on', S.prefs.repeat !== 'off');
  $('#sh-repeat').innerHTML = S.prefs.repeat === 'one' ? '&#128258;' : '&#8635;';
  document.title = t ? (t.t + ' - ' + (t.a || 'FreeSpotify')) : 'FreeSpotify';
}

/* The docked player's height decides how much bottom padding the list needs. */
function measureDock() {
  const h = $('#yt').classList.contains('hidden') ? 0 : $('#yt').offsetHeight;
  document.documentElement.style.setProperty('--dockh', h + 'px');
}

/* The iframe is never re-parented; full screen just repositions the same
 * element over the gap the sheet leaves for it. */
function placeYT() {
  const yt = $('#yt');
  if (!S.sheet) {
    yt.className = 'dock' + (S.queue.length ? '' : ' hidden');
    yt.style.cssText = '';
    measureDock();
    return;
  }
  const r = $('.ytslot').getBoundingClientRect();
  yt.className = 'full';
  yt.style.cssText = 'top:' + r.top + 'px;left:' + r.left + 'px;width:' + r.width +
                     'px;height:' + r.height + 'px;right:auto;bottom:auto;transform:none';
}
function openSheet() {
  if (!S.queue.length) return;
  S.sheet = true;
  $('#sheet').classList.remove('hidden');
  requestAnimationFrame(placeYT);
}
function closeSheet() {
  S.sheet = false;
  $('#sheet').classList.add('hidden');
  placeYT();
}

function tick() {
  if (!YTP || !YTP.getDuration) return;
  let cur = 0, dur = 0, st = -1;
  try {
    st = YTP.getPlayerState(); cur = YTP.getCurrentTime() || 0; dur = YTP.getDuration() || 0;
  } catch (e) { return; }

  /* YouTube plays its ads outside the state machine: getPlayerState stays at
     UNSTARTED and no event fires, while the clock runs. Without this the play
     button would show "play" over a playing ad, and pressing it would reload
     the video and earn you a second ad. */
  const ad = st === -1 && cur > 0;
  if (ad !== S.ad) {
    S.ad = ad;
    if (ad) { S.playing = true; busy(true, 'Ad'); } else { busy(false); }
    syncPlay();
  }

  if (!S.sheet) return;
  if (S.ad) {
    $('#sh-cur').textContent = 'Ad';
    $('#sh-dur').textContent = mmss(cur);
    $('#sh-fill').style.width = '0%';
    return;
  }
  $('#sh-cur').textContent = mmss(cur);
  $('#sh-dur').textContent = mmss(dur);
  $('#sh-fill').style.width = (dur ? (cur / dur) * 100 : 0) + '%';
}

/* =======================================================================
   Rendering
   ======================================================================= */
function songRow(song, list, i, opts) {
  opts = opts || {};
  const r = el('div', 'row');
  r.dataset.v = song.v;
  const b = S.blocked[song.v];
  if (b) r.classList.add('blocked');
  r.innerHTML =
    '<img loading="lazy" src="' + thumb(song.v) + '" alt="">' +
    '<div style="min-width:0"><div class="t">' + esc(song.t) + '</div>' +
    '<div class="a">' + esc(song.a) + (song.d ? ' &middot; ' + mmss(song.d) : '') + '</div>' +
    (b ? '<div class="warn">Unplayable here - ' + esc(b.why) + '</div>' : '') +
    '</div>' +
    '<div class="acts"><button title="More">&#8943;</button></div>';
  r.querySelector('.acts button').onclick = e => { e.stopPropagation(); menu(e, song, opts); };
  r.onclick = () => playList(list, i, opts.label);
  return r;
}
function rows(list, opts) {
  const box = el('div', 'rows');
  list.forEach((s, i) => box.appendChild(songRow(s, list, i, opts)));
  return box;
}
function markRows() {
  const v = (current() || {}).v;
  $$('.row').forEach(r => r.classList.toggle('playing', r.dataset.v === v));
}
function songCard(song, list, i) {
  const c = el('div', 'card');
  c.innerHTML =
    '<img loading="lazy" src="' + thumb(song.v) + '" alt="">' +
    '<div class="t">' + esc(song.t) + '</div>' +
    '<div class="a">' + esc(song.a) + '</div>';
  c.onclick = () => playList(list, i);
  return c;
}
function shelf(title, list, more) {
  const wrap = el('div');
  const h = el('h2', '', esc(title));
  if (more) { const m = el('span', 'more', esc(more.label)); m.onclick = more.fn; h.appendChild(m); }
  wrap.appendChild(h);
  const s = el('div', 'shelf');
  list.forEach((t, i) => s.appendChild(songCard(t, list, i)));
  wrap.appendChild(s);
  return wrap;
}
function header(title, sub, chips) {
  const h = el('div');
  h.appendChild(el('h1', '', esc(title)));
  if (sub) h.appendChild(el('div', 'sub', esc(sub)));
  if (chips && chips.length) {
    const row = el('div', 'chips');
    chips.forEach(c => { const n = el('div', 'chip' + (c.on ? ' on' : ''), esc(c.label));
                         n.onclick = c.fn; row.appendChild(n); });
    h.appendChild(row);
  }
  return h;
}
function empty(title, body) {
  return el('div', 'empty', '<b>' + esc(title) + '</b>' + esc(body || ''));
}

/* --------------------------------------------------------------- menu -- */
function menu(ev, song, opts) {
  const m = $('#menu');
  const pls = playlists();
  let html = '<div class="lbl">' + esc(song.t) + '</div>';
  html += '<button data-a="next">Play next</button>';
  html += '<button data-a="queue">Add to queue</button>';
  html += '<button data-a="like">' + (isLiked(song.v) ? 'Unlike' : 'Like') + '</button>';
  html += '<button data-a="yt">Open in YouTube</button>';
  if (opts && opts.playlist) {
    html += '<div class="sep"></div><button data-a="drop">Take out of ' +
            esc(opts.playlist) + '</button>';
  }
  html += '<div class="sep"></div><div class="lbl">Add to playlist</div>';
  Object.keys(pls).forEach(n => {
    html += '<button data-a="add" data-n="' + esc(n) + '">' + esc(n) + '</button>';
  });
  html += '<button data-a="newpl">New playlist...</button>';
  m.innerHTML = html;
  m.classList.remove('hidden');

  const x = Math.min(ev.clientX, window.innerWidth - 200);
  const y = Math.min(ev.clientY, window.innerHeight - Math.min(m.offsetHeight, 300) - 20);
  m.style.left = Math.max(8, x) + 'px';
  m.style.top = Math.max(8, y) + 'px';

  m.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    const a = b.dataset.a;
    m.classList.add('hidden');
    if (a === 'next')  enqueue([song], true);
    if (a === 'queue') enqueue([song], false);
    if (a === 'like')  toggleLike(song);
    if (a === 'yt')    window.open('https://www.youtube.com/watch?v=' + song.v, '_blank');
    if (a === 'drop')  removeFrom(opts.playlist, song.v);
    if (a === 'add')   addTo(b.dataset.n, [song]);
    if (a === 'newpl') ask('New playlist', 'Name', n => {
      if (playlists()[n]) return toast('That name is taken');
      S.edits.make[n] = []; saveEdits(); addTo(n, [song]);
    });
  };
}
function ask(title, placeholder, cb) {
  const m = $('#modal');
  $('#modal-body').innerHTML =
    '<h3>' + esc(title) + '</h3><input id="mi" placeholder="' + esc(placeholder || '') +
    '"><div class="act"><button class="no">Cancel</button><button class="ok">OK</button></div>';
  m.classList.remove('hidden');
  const inp = $('#mi');
  setTimeout(() => inp.focus(), 50);
  const close = () => m.classList.add('hidden');
  const go = () => { const v = inp.value.trim(); close(); if (v) cb(v); };
  m.querySelector('.ok').onclick = go;
  m.querySelector('.no').onclick = close;
  inp.onkeydown = e => { if (e.key === 'Enter') go(); if (e.key === 'Escape') close(); };
}
function confirmBox(title, body, okLabel, cb) {
  const m = $('#modal');
  $('#modal-body').innerHTML =
    '<h3>' + esc(title) + '</h3><p>' + esc(body) + '</p>' +
    '<div class="act"><button class="no">Cancel</button><button class="ok">' +
    esc(okLabel) + '</button></div>';
  m.classList.remove('hidden');
  m.querySelector('.no').onclick = () => m.classList.add('hidden');
  m.querySelector('.ok').onclick = () => { m.classList.add('hidden'); cb(); };
}

/* =======================================================================
   Search - YouTube Data API v3, cached hard
   -----------------------------------------------------------------------
   The free quota is 10,000 units a day. search.list costs 100 and the
   videos.list that follows it (for durations) costs 1, so a fresh search is
   101 units and you get about 99 of them a day. Every result set is therefore
   cached on the phone and a repeated query costs nothing.
   ======================================================================= */
const API = 'https://www.googleapis.com/youtube/v3/';
const QUOTA_DAY = 10000;
const SEARCH_COST = 101;
const CACHE_MAX = 150;

function quota() {
  let q = DB.get('quota', { day: '', used: 0 });
  if (q.day !== quotaDay()) { q = { day: quotaDay(), used: 0 }; DB.set('quota', q); }
  return q;
}
function spend(units) {
  const q = quota(); q.used += units; DB.set('quota', q);
}
const searchesLeft = () => Math.max(0, Math.floor((QUOTA_DAY - quota().used) / SEARCH_COST));

const ckey = q => 'c.' + q.trim().toLowerCase().replace(/\s+/g, ' ');
function cacheGet(q) {
  const hit = DB.get(ckey(q), null);
  if (!hit) return null;
  const age = (Date.now() - hit.at) / 86400000;
  if (age > CFG.cacheDays) { DB.del(ckey(q)); return null; }
  return hit;
}
function cacheSet(q, items) {
  const key = ckey(q);
  DB.set(key, { at: Date.now(), items: items });
  const order = DB.get('corder', []).filter(k => k !== key);
  order.push(key);
  while (order.length > CACHE_MAX) DB.del(order.shift());
  DB.set('corder', order);
}

/* The API hands back titles with HTML entities already applied ("Perform
   &quot;Creep&quot;"), so they have to be decoded before anything escapes them
   a second time. &amp; last, or it would undo the others. */
const unesc = s => String(s == null ? '' : s)
  .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/&amp;/g, '&');

/* YouTube titles are "artist - song (Official Video)". Pull them apart so the
   rows look like the rest of the app. */
const JUNK = /\s*[([](?:\s*official)?\s*(?:music\s*)?(?:video|audio|lyrics?|lyric video|visuali[sz]er|mv|hd|hq|4k|full album|explicit)\b[^)\]]*[)\]]/gi;
function clean(rawTitle, channel) {
  let t = unesc(rawTitle).replace(JUNK, '').replace(/\s{2,}/g, ' ').trim();
  let a = unesc(channel).replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
  const m = t.split(/\s+[-–—]\s+/);
  if (m.length >= 2 && m[0].length <= 48) {
    a = m[0].trim();
    t = m.slice(1).join(' - ').trim();
  }
  return { t: t || rawTitle || '', a: a };
}
/* PT4M13S -> 253 */
function isoSecs(s) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || '');
  if (!m) return 0;
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

async function apiGet(path, params) {
  const u = new URL(API + path);
  Object.keys(params).forEach(k => u.searchParams.set(k, params[k]));
  u.searchParams.set('key', CFG.apiKey);
  const r = await fetch(u.toString());
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = (body.error && body.error.errors && body.error.errors[0]) || {};
    const e = new Error(err.reason || body.error && body.error.message || ('HTTP ' + r.status));
    e.reason = err.reason || '';
    e.status = r.status;
    throw e;
  }
  return body;
}
function apiMessage(e) {
  if (e.reason === 'quotaExceeded' || e.reason === 'dailyLimitExceeded')
    return 'Daily search quota used up. Cached searches still work; it resets at midnight Pacific.';
  if (e.reason === 'keyInvalid' || e.status === 400)
    return 'That API key was rejected. Check it in config.js.';
  if (e.reason === 'ipRefererBlocked')
    return 'The key is restricted to a different site. Add this site in the Google Cloud console.';
  if (e.reason === 'accessNotConfigured')
    return 'YouTube Data API v3 is not enabled on that Cloud project.';
  return 'Search failed: ' + e.message;
}

async function doSearch(q, force) {
  q = (q || '').trim();
  if (!q) return;
  S.query = q;
  const box = $('#results');
  if (!box) return;

  if (!force) {
    const hit = cacheGet(q);
    if (hit) {
      S.lastResults = hit.items; S.lastAt = hit.at;
      paintResults(box, hit.items, q, hit.at);
      return;
    }
  }
  if (!CFG.apiKey) { box.innerHTML = ''; box.appendChild(setupNote()); return; }
  if (searchesLeft() <= 0) {
    box.innerHTML = '';
    box.appendChild(empty('No searches left today',
      'The quota resets at midnight Pacific. Searches you have already run still open instantly.'));
    return;
  }

  box.innerHTML = '';
  busy(true, 'Searching');
  try {
    /* videoEmbeddable=true asks YouTube to leave out anything that cannot play
       off-site, so most blocked videos never reach the list at all. */
    const res = await apiGet('search', {
      part: 'snippet', q: q, type: 'video', maxResults: CFG.results,
      videoEmbeddable: 'true', videoSyndicated: 'true'
    });
    spend(100);
    const ids = (res.items || []).map(i => i.id && i.id.videoId).filter(Boolean);
    const meta = {};
    if (ids.length) {
      const det = await apiGet('videos', { part: 'contentDetails,status', id: ids.join(',') });
      spend(1);
      (det.items || []).forEach(v => { meta[v.id] = v; });
    }
    const items = [];
    (res.items || []).forEach(i => {
      const v = i.id && i.id.videoId;
      if (!v) return;
      const m = meta[v];
      const c = clean(i.snippet.title, i.snippet.channelTitle);
      if (m && m.status && m.status.embeddable === false) {
        markBlocked({ v: v, t: c.t, a: c.a }, 'embedding blocked');
        return;
      }
      items.push({ v: v, t: c.t, a: c.a,
                   d: m ? isoSecs(m.contentDetails && m.contentDetails.duration) : 0 });
    });
    cacheSet(q, items);
    S.lastResults = items; S.lastAt = Date.now();
    paintResults(box, items, q, S.lastAt);
  } catch (e) {
    box.innerHTML = '';
    box.appendChild(empty('Could not search', apiMessage(e)));
  } finally {
    busy(false);
  }
}

function paintResults(box, items, q, at) {
  box.innerHTML = '';
  if (!items.length) {
    box.appendChild(empty('Nothing found', 'Try fewer words.'));
    return;
  }
  const cached = Date.now() - at > 4000;
  const bar = el('div', 'sub');
  bar.innerHTML = esc(items.length + ' results') +
    (cached ? ' &middot; cached ' + ago(at) + ' <span class="more" id="refresh">refresh</span>' : '');
  box.appendChild(bar);
  if (cached) $('#refresh').onclick = () => doSearch(q, true);
  const chips = el('div', 'chips');
  const playAll = el('div', 'chip', 'Play all');
  playAll.onclick = () => playList(items, 0, 'search');
  const qAll = el('div', 'chip', 'Queue all');
  qAll.onclick = () => enqueue(items, false);
  chips.appendChild(playAll); chips.appendChild(qAll);
  box.appendChild(chips);
  box.appendChild(rows(items, { label: 'search: ' + q }));
  markRows();
}
function ago(t) {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
}

/* ----------------------------------------------- scan for dead videos -- */
/* One videos.list call covers 50 ids for 1 unit, so checking all five
   playlists costs about 14 units of the 10,000. */
async function scanBlocked() {
  if (!CFG.apiKey) { toast('Needs an API key'); return; }
  const pls = playlists();
  const ids = [];
  const by = {};
  Object.keys(pls).forEach(n => pls[n].forEach(s => {
    if (!by[s.v]) { by[s.v] = s; ids.push(s.v); }
  }));
  if (!ids.length) return;
  const chunks = [];
  for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
  busy(true, 'Checking 0/' + ids.length);
  let found = 0, checked = 0;
  try {
    for (const ch of chunks) {
      const det = await apiGet('videos', { part: 'status', id: ch.join(',') });
      spend(1);
      const back = new Set((det.items || []).map(v => v.id));
      (det.items || []).forEach(v => {
        if (v.status && v.status.embeddable === false) {
          markBlocked(by[v.id], 'embedding blocked'); found++;
        } else if (S.blocked[v.id] && S.blocked[v.id].why === 'embedding blocked') {
          delete S.blocked[v.id];                    // the uploader allowed it since
        }
      });
      ch.forEach(v => {
        if (!back.has(v)) { markBlocked(by[v], 'deleted or private'); found++; }
      });
      checked += ch.length;
      busy(true, 'Checking ' + checked + '/' + ids.length);
    }
    DB.set('blocked', S.blocked);
    toast(found ? found + ' unplayable - see Library' : 'All ' + ids.length + ' are playable',
          3500);
  } catch (e) {
    toast(apiMessage(e), 4000);
  } finally {
    busy(false);
    draw();
  }
}

/* =======================================================================
   Views
   ======================================================================= */
function setupNote() {
  const n = el('div', 'note');
  n.innerHTML =
    '<b>Search needs a free YouTube API key</b>' +
    '<ol>' +
    '<li>Open <code>console.cloud.google.com</code> and make a project.</li>' +
    '<li>APIs &amp; Services &rarr; Library &rarr; enable <b>YouTube Data API v3</b>.</li>' +
    '<li>Credentials &rarr; Create credentials &rarr; API key.</li>' +
    '<li>Edit the key: Application restrictions &rarr; <b>Websites</b>, add this site. ' +
    'API restrictions &rarr; <b>YouTube Data API v3</b> only.</li>' +
    '<li>Paste it into <code>config.js</code> and publish again.</li>' +
    '</ol>' +
    'Playlists, likes, history and the queue all work without a key. ' +
    'See <code>SETUP.md</code> for the long version.';
  return n;
}

const VIEWS = {};

VIEWS.home = host => {
  const pls = playlists();
  const names = Object.keys(pls);
  const hour = new Date().getHours();
  host.appendChild(header(hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening',
    names.length + ' playlists, ' + names.reduce((n, k) => n + pls[k].length, 0) + ' songs'));

  const grid = el('div', 'grid');
  names.forEach(n => {
    const c = el('div', 'plcard');
    c.innerHTML = '<div class="n">' + esc(n) + '</div><div class="c">' +
                  pls[n].length + ' songs</div>';
    c.onclick = () => go('playlist', n);
    grid.appendChild(c);
  });
  if (S.likes.length) {
    const c = el('div', 'plcard');
    c.innerHTML = '<div class="n">&#9829; Liked</div><div class="c">' +
                  S.likes.length + ' songs</div>';
    c.onclick = () => go('liked');
    grid.appendChild(c);
  }
  host.appendChild(grid);

  if (S.hist.length) {
    host.appendChild(shelf('Recently played', S.hist.slice(0, 20),
      { label: 'all', fn: () => go('history') }));
  }
  if (!names.length) {
    host.appendChild(empty('No playlists', 'data/playlists.json did not load.'));
  }
};

VIEWS.search = host => {
  host.appendChild(header('Search', CFG.apiKey
    ? searchesLeft() + ' fresh searches left today'
    : 'No API key yet - playlists still work'));
  const inp = el('input');
  inp.id = 'q'; inp.type = 'search'; inp.placeholder = 'Songs, artists, anything...';
  inp.autocomplete = 'off'; inp.value = S.query || '';
  host.appendChild(inp);
  const box = el('div'); box.id = 'results';
  host.appendChild(box);

  let t;
  inp.oninput = () => { clearTimeout(t); t = setTimeout(() => {
    const v = inp.value.trim();
    if (v.length >= 2) { const hit = cacheGet(v); if (hit) doSearch(v); }
  }, 300); };
  inp.onkeydown = e => { if (e.key === 'Enter') { inp.blur(); doSearch(inp.value); } };
  inp.onsearch = () => doSearch(inp.value);

  if (S.query && S.lastResults) paintResults(box, S.lastResults, S.query, S.lastAt || 0);
  else if (!CFG.apiKey) box.appendChild(setupNote());
  else box.appendChild(empty('Type and press return', 'Repeat searches are free - they come from the cache.'));
};

VIEWS.library = host => {
  host.appendChild(header('Library'));
  const pls = playlists();
  const list = el('div', 'rows');
  const link = (label, count, fn) => {
    const r = el('div', 'row');
    r.style.gridTemplateColumns = '1fr auto';
    r.innerHTML = '<div class="t">' + label + '</div><div class="a">' + esc(count) + '</div>';
    r.onclick = fn;
    return r;
  };
  Object.keys(pls).forEach(n => list.appendChild(
    link(esc(n), pls[n].length + ' songs', () => go('playlist', n))));
  list.appendChild(link('&#9829; Liked', S.likes.length, () => go('liked')));
  list.appendChild(link('&#8635; Recently played', S.hist.length, () => go('history')));
  const nblocked = Object.keys(S.blocked).length;
  list.appendChild(link('&#9888; Unplayable', nblocked, () => go('blocked')));
  list.appendChild(link('&#9881; Settings', '', () => go('settings')));
  host.appendChild(list);

  const chips = el('div', 'chips');
  const np = el('div', 'chip', '+ New playlist');
  np.onclick = () => ask('New playlist', 'Name', n => {
    if (playlists()[n]) return toast('That name is taken');
    S.edits.make[n] = []; saveEdits(); draw();
  });
  chips.appendChild(np);
  host.appendChild(chips);
};

VIEWS.playlist = (host, name) => {
  const pls = playlists();
  const songs = pls[name];
  if (!songs) { host.appendChild(empty('Gone', 'That playlist no longer exists.')); return; }
  const mine = Object.prototype.hasOwnProperty.call(S.edits.make, name);
  const secs = songs.reduce((n, s) => n + (s.d || 0), 0);
  host.appendChild(header(name,
    songs.length + ' songs' + (secs ? ' · ' + Math.round(secs / 60) + ' min' : ''),
    [
      { label: '▶ Play', fn: () => playList(songs, 0, name) },
      { label: '⇄ Shuffle', fn: () => {
          S.prefs.shuffle = true; savePrefs();
          playList(songs, Math.floor(Math.random() * songs.length), name); syncNow(); } },
      { label: '☰ Queue all', fn: () => enqueue(songs, false) },
      { label: mine ? 'Delete playlist' : 'Hide playlist', fn: () =>
          confirmBox(mine ? 'Delete ' + name + '?' : 'Hide ' + name + '?',
            mine ? 'This playlist only exists on this phone. It cannot be undone.'
                 : 'It stays in the published copy and comes back if you reset this phone’s data.',
            mine ? 'Delete' : 'Hide', () => {
              if (mine) delete S.edits.make[name];
              else if (S.edits.del.indexOf(name) < 0) S.edits.del.push(name);
              saveEdits(); go('library');
            }) }
    ]));
  if (!songs.length) host.appendChild(empty('Empty', 'Add songs from search.'));
  else host.appendChild(rows(songs, { playlist: name, label: name }));
};

VIEWS.liked = host => {
  host.appendChild(header('Liked', S.likes.length + ' songs', S.likes.length ? [
    { label: '▶ Play', fn: () => playList(S.likes, 0, 'Liked') },
    { label: '⇄ Shuffle', fn: () => { S.prefs.shuffle = true; savePrefs();
        playList(S.likes, Math.floor(Math.random() * S.likes.length), 'Liked'); syncNow(); } }
  ] : null));
  if (!S.likes.length) host.appendChild(empty('Nothing liked yet', 'Tap the heart while a song plays.'));
  else host.appendChild(rows(S.likes, { label: 'Liked' }));
};

VIEWS.history = host => {
  host.appendChild(header('Recently played', S.hist.length + ' songs', S.hist.length ? [
    { label: 'Clear', fn: () => confirmBox('Clear history?', 'Only on this phone.', 'Clear',
        () => { S.hist = []; DB.set('hist', S.hist); draw(); }) }
  ] : null));
  if (!S.hist.length) host.appendChild(empty('Nothing yet', ''));
  else host.appendChild(rows(S.hist, { label: 'Recently played' }));
};

VIEWS.blocked = host => {
  const ids = Object.keys(S.blocked);
  const list = ids.map(v => Object.assign({ v: v }, S.blocked[v]));
  host.appendChild(header('Unplayable here',
    ids.length ? ids.length + ' songs YouTube will not embed' : 'None found',
    [
      { label: 'Check all playlists', fn: scanBlocked },
      ids.length ? { label: 'Clear list', fn: () => {
          S.blocked = {}; DB.set('blocked', S.blocked); draw(); } } : null
    ].filter(Boolean)));
  host.appendChild(el('div', 'note',
    'These are songs whose uploader turned off playback outside YouTube, or that have ' +
    'since been deleted or made private. They are skipped automatically during playback. ' +
    'Tap one to open it on YouTube, or search for another upload of the same song.'));
  if (!list.length) return;
  const box = el('div', 'rows');
  list.forEach(s => {
    const r = el('div', 'row blocked');
    r.innerHTML =
      '<img loading="lazy" src="' + thumb(s.v) + '" alt="">' +
      '<div style="min-width:0"><div class="t">' + esc(s.t || s.v) + '</div>' +
      '<div class="a">' + esc(s.a || '') + '</div>' +
      '<div class="warn">' + esc(s.why || '') + '</div></div>' +
      '<div class="acts"><button title="YouTube">&#8599;</button></div>';
    r.querySelector('button').onclick = e => {
      e.stopPropagation();
      window.open('https://www.youtube.com/watch?v=' + s.v, '_blank');
    };
    r.onclick = () => { S.query = (s.a ? s.a + ' ' : '') + (s.t || ''); go('search'); };
    box.appendChild(r);
  });
  host.appendChild(box);
};

VIEWS.queue = host => {
  host.appendChild(header('Queue', S.queue.length
    ? (S.label ? 'From ' + S.label : S.queue.length + ' songs')
    : 'Nothing queued', S.queue.length ? [
      { label: S.prefs.shuffle ? '⇄ Shuffle on' : '⇄ Shuffle off', on: S.prefs.shuffle,
        fn: () => { S.prefs.shuffle = !S.prefs.shuffle; savePrefs(); newBag(); syncNow(); draw(); } },
      { label: 'Repeat: ' + S.prefs.repeat, on: S.prefs.repeat !== 'off',
        fn: () => { S.prefs.repeat = { off: 'all', all: 'one', one: 'off' }[S.prefs.repeat];
                    savePrefs(); syncNow(); draw(); } },
      { label: 'Clear', fn: () => { S.queue = []; S.qi = -1; S.label = ''; saveQueue();
          try { YTP.stopVideo(); } catch (e) {}
          S.playing = false; document.body.classList.remove('playing');
          closeSheet(); syncPlay(); syncNow(); placeYT(); draw(); } }
    ] : null));
  if (!S.queue.length) {
    host.appendChild(empty('Nothing queued', 'Play a playlist or a search result.'));
    return;
  }
  const box = el('div', 'rows');
  S.queue.forEach((s, i) => {
    const r = el('div', 'row');
    r.dataset.v = s.v;
    r.innerHTML =
      '<img loading="lazy" src="' + thumb(s.v) + '" alt="">' +
      '<div style="min-width:0"><div class="t">' + esc(s.t) + '</div>' +
      '<div class="a">' + (i === S.qi ? 'Playing now · ' : '') + esc(s.a) + '</div></div>' +
      '<div class="acts"><button title="Take out">&times;</button></div>';
    r.querySelector('button').onclick = e => {
      e.stopPropagation();
      S.queue.splice(i, 1);
      if (i < S.qi) S.qi--;
      else if (i === S.qi) S.qi = Math.min(S.qi, S.queue.length - 1);
      newBag(); saveQueue(); draw();
    };
    r.onclick = () => { S.qi = i; saveQueue(); cue(current()); markRows(); };
    box.appendChild(r);
  });
  host.appendChild(box);
};

VIEWS.settings = host => {
  host.appendChild(header('Settings'));
  const q = quota();
  const cached = DB.get('corder', []).length;
  const info = el('div', 'note');
  info.innerHTML =
    '<b>Search</b><br>' +
    'API key: ' + (CFG.apiKey ? 'set' : '<b>missing</b>') + '<br>' +
    'Used today: ' + q.used + ' of ' + QUOTA_DAY + ' units (' + searchesLeft() +
    ' searches left)<br>' +
    'Cached searches: ' + cached + '<br>' +
    'Quota resets at midnight Pacific.';
  host.appendChild(info);
  if (LOCAL) {
    host.appendChild(el('div', 'note',
      '<b>Running on localhost</b><br>YouTube refuses to embed many videos from a ' +
      'local address even when they embed fine from the published site, so skips ' +
      'here mean nothing and are not recorded. Judge playback from the real URL.'));
  }
  if (!CFG.apiKey) host.appendChild(setupNote());

  const chips = el('div', 'chips');
  const add = (label, fn) => { const c = el('div', 'chip', label); c.onclick = fn; chips.appendChild(c); };
  add('Check playlists for dead videos', scanBlocked);
  add('Clear search cache', () => confirmBox('Clear cached searches?',
    cached + ' saved result sets. Searching again will spend quota.', 'Clear', () => {
      DB.get('corder', []).forEach(k => DB.del(k));
      DB.del('corder'); toast('Cache cleared'); draw();
    }));
  add('Reset this phone’s data', () => confirmBox('Reset everything on this phone?',
    'Likes, history, queue, playlist edits and the search cache. The five published ' +
    'playlists come back as they were. Cannot be undone.', 'Reset', () => {
      DB.keys().forEach(k => DB.del(k));
      location.reload();
    }));
  host.appendChild(chips);

  const about = el('div', 'note');
  about.innerHTML =
    '<b>How this one works</b><br>' +
    'Playback is YouTube’s own embedded player, so YouTube’s ads play and the ' +
    'music stops when the phone locks or you switch apps. Nothing is downloaded. ' +
    'Your likes, history, queue and playlist edits live only in this phone’s browser ' +
    'storage - clearing Safari’s website data wipes them.' +
    '<br><br><b>Offline</b><br>' +
    'The app shell is cached so it opens without a signal, but playback needs the network.';
  host.appendChild(about);
};

/* ----------------------------------------------------------- routing -- */
const TAB_OF = { home: 'home', search: 'search', library: 'library', playlist: 'library',
                 liked: 'library', history: 'library', blocked: 'library',
                 settings: 'library', queue: 'queue' };

function go(view, arg) {
  S.view = view; S.viewArg = arg == null ? null : arg;
  draw();
  $('#main').scrollTop = 0;
}
function draw() {
  const host = $('#view');
  host.innerHTML = '';
  (VIEWS[S.view] || VIEWS.home)(host, S.viewArg);
  const tab = TAB_OF[S.view] || 'home';
  $$('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === tab));
  markRows();
}

/* =======================================================================
   Wiring
   ======================================================================= */
$$('#tabbar button').forEach(b => {
  b.onclick = () => go(b.dataset.view);
});
$('#play').onclick    = togglePlay;
$('#next').onclick    = () => next(false);
$('#prev').onclick    = prev;
$('#np-like').onclick = () => toggleLike(current());
$('#expand').onclick  = openSheet;
$('#np').onclick      = openSheet;

$('#sheet-close').onclick = closeSheet;
$('#sh-play').onclick     = togglePlay;
$('#sh-next').onclick     = () => next(false);
$('#sh-prev').onclick     = prev;
$('#sh-like').onclick     = () => toggleLike(current());
$('#sh-shuffle').onclick  = () => {
  S.prefs.shuffle = !S.prefs.shuffle; savePrefs(); newBag(); syncNow();
  toast('Shuffle ' + (S.prefs.shuffle ? 'on' : 'off'));
};
$('#sh-repeat').onclick = () => {
  S.prefs.repeat = { off: 'all', all: 'one', one: 'off' }[S.prefs.repeat];
  savePrefs(); syncNow();
  toast('Repeat ' + (S.prefs.repeat === 'one' ? 'this song' : S.prefs.repeat));
};
$('#sh-queue').onclick = () => { closeSheet(); go('queue'); };
$('#sh-yt').onclick = () => {
  const t = current();
  if (t) window.open('https://www.youtube.com/watch?v=' + t.v, '_blank');
};
$('#sh-bar').onclick = e => {
  const r = e.currentTarget.getBoundingClientRect();
  let dur = 0;
  try { dur = YTP.getDuration() || 0; } catch (err) { return; }
  if (!dur) return;
  try { YTP.seekTo(dur * Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), true); }
  catch (err) {}
};

document.addEventListener('click', e => {
  const m = $('#menu');
  if (!m.classList.contains('hidden') && !m.contains(e.target)) m.classList.add('hidden');
}, true);
$('#modal').onclick = e => { if (e.target.id === 'modal') $('#modal').classList.add('hidden'); };

window.addEventListener('resize', () => { placeYT(); });
window.addEventListener('orientationchange', () => setTimeout(placeYT, 350));

/* ----------------------------------------------------------- startup -- */
async function boot() {
  syncNow(); syncPlay();
  try {
    const r = await fetch('playlists.json', { cache: 'no-cache' });
    S.seeds = await r.json();
  } catch (e) {
    toast('Could not load playlists');
    S.seeds = {};
  }
  draw();
  loadAPI();
  if (S.queue.length) {
    document.body.classList.add('playing');
    $('#yt').classList.remove('hidden');
    measureDock();
    /* Restore where you were without starting the music on its own - iOS would
       block that anyway, and nobody wants a page that plays when it opens. */
    S.restore = true;
    cue(current());
    syncNow();
  }
  setInterval(tick, 500);
}
boot();
