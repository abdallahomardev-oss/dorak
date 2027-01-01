/* دورك — transport over Firebase Realtime Database (REST + server-sent events).
   No SDK: the whole protocol is fetch + EventSource.
   Everything that decides a game outcome lives in rules.json, not here. */
var Net = (function () {
  var KEY = 'AIzaSyCR5zgGc0ZD_XfTviko3bLat5GnGFii5Mg';
  var DB = 'https://dorak-fbd92-default-rtdb.europe-west1.firebasedatabase.app';
  var SKEY = 'dorak.auth.v1';
  var RKEY = 'dorak.room.v1';
  var s = null;

  function readLS(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function writeLS(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  /* ---------- anonymous auth ---------- */
  function signUp() {
    return fetch('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + KEY, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnSecureToken: true })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.idToken) throw new Error('auth: ' + ((j.error && j.error.message) || 'failed'));
      s = { uid: j.localId, idToken: j.idToken, refreshToken: j.refreshToken, exp: Date.now() + 50 * 60 * 1000 };
      writeLS(SKEY, s);
      return s;
    });
  }
  function refresh() {
    var cur = s || readLS(SKEY);
    if (!cur || !cur.refreshToken) return signUp();
    return fetch('https://securetoken.googleapis.com/v1/token?key=' + KEY, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(cur.refreshToken)
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (!j.id_token) return signUp();
      s = { uid: j.user_id, idToken: j.id_token, refreshToken: j.refresh_token, exp: Date.now() + 50 * 60 * 1000 };
      writeLS(SKEY, s);
      return s;
    });
  }
  function deadline(p, ms) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { var e = new Error('timeout'); e.timeout = true; reject(e); }, ms);
      p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
  }
  var authP = null;
  function auth() {
    // one sign-in at a time: two callers must never end up as two different
    // anonymous users, or every write after that is refused
    if (authP) return authP;
    s = s || readLS(SKEY);
    if (s && s.exp > Date.now() + 60000) return Promise.resolve(s);
    authP = deadline(s ? refresh() : signUp(), 12000).then(function (v) { authP = null; return v; },
                                                          function (e) { authP = null; throw e; });
    return authP;
  }

  /* ---------- raw REST ---------- */
  async function api(method, path, body, retried, keepalive) {
    var a = await auth();
    var res = await fetch(DB + path + '.json?auth=' + encodeURIComponent(a.idToken), {
      method: method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive: keepalive === true
    });
    var txt = await res.text();
    // the database answers 401 both for an expired token and for a refused rule:
    // only the first one is worth a token refresh, the second one is a real answer
    if (res.status === 401 && !retried && /expired|invalid|credential/i.test(txt)) {
      await refresh();
      return api(method, path, body, true, keepalive);
    }
    if (!res.ok) {
      var e = new Error('http ' + res.status);
      e.status = res.status;
      e.denied = (res.status === 401 || res.status === 403);
      throw e;
    }
    return txt ? JSON.parse(txt) : null;
  }
  var TS = { '.sv': 'timestamp' };

  /* ---------- rooms ---------- */
  function create(code, me, game) {
    var room = {
      createdAt: TS,
      host: { uid: s.uid, name: me.name, gender: me.gender },
      moves: 0
    };
    // a room with no game is an XO room: only the pairs rooms need the field
    if (game === 'mem') room.game = 'mem';
    return api('PUT', '/rooms/' + code, room);
  }
  function join(code, me) {
    return api('PUT', '/rooms/' + code + '/guest', { uid: s.uid, name: me.name, gender: me.gender });
  }
  function get(code) { return api('GET', '/rooms/' + code); }
  function move(code, cell, mark, moves) {
    var u = {}; u['board/' + cell] = mark; u.moves = moves + 1;
    return api('PATCH', '/rooms/' + code, u);
  }
  function round(code, index, winner, line) {
    var u = {};
    u['rounds/' + index] = { winner: winner, line: line, at: TS };
    u.finished = true;                       // the room may be reset from now on
    return api('PATCH', '/rooms/' + code, u).catch(function (e) {
      if (!e || !e.denied) throw e;
      // rules that do not know `finished` yet: record the round on its own
      return api('PUT', '/rooms/' + code + '/rounds/' + index, { winner: winner, line: line, at: TS });
    });
  }
  function finishStrict(code) { return api('PATCH', '/rooms/' + code, { finished: true }); }
  function finish(code) {
    return api('PATCH', '/rooms/' + code, { finished: true })
      .catch(function (e) { if (e && !e.denied) throw e; });
  }
  function rematch(code, start) {
    // `start` is the seat that opens the next round (the winner, or the other
    // seat after a draw); rules that do not know it yet still get the reset
    var s = start === 1 ? 1 : 0;
    return api('PATCH', '/rooms/' + code, { board: null, moves: 0, finished: null, start: s }).catch(function (e) {
      if (!e || !e.denied) throw e;
      return api('PATCH', '/rooms/' + code, { board: null, moves: 0, start: s }).catch(function (e2) {
        if (!e2 || !e2.denied) throw e2;
        return api('PATCH', '/rooms/' + code, { board: null, moves: 0 });
      });
    });
  }
  /* matching pairs: the round state in one write. memReset is the round start (got
     must clear); memSet is every write after it. */
  function memSet(code, node) { return api('PUT', '/rooms/' + code + '/mem', node); }
  function memReset(code, node) { return api('PUT', '/rooms/' + code + '/mem', node); }
  /* a reaction is one small node the room watches; the id only has to differ
     between two reactions so both sides can tell a new one from the last one */
  function react(code, by, text, ph, id) {
    return api('PUT', '/rooms/' + code + '/react', { by: by, text: text, ph: !!ph, at: id });
  }
  function close(code) { return api('DELETE', '/rooms/' + code); }

  /* ---------- presence ----------
     A player's presence is a heartbeat whose time the server writes, not the
     device: `beat` is a server timestamp, so neither phone's clock decides who
     is still in the room. `bye` is the same stamp written on the way out when
     the browser lets us; a later beat always outranks an older bye, so a player
     who comes back is present again without anyone clearing the flag. */
  function seatKey(seat) { return seat === 1 ? 'guest' : 'host'; }
  function presence(code, seat) {
    var u = {};
    u['presence/' + seatKey(seat) + '/beat'] = TS;
    return api('PATCH', '/rooms/' + code, u);
  }
  function presenceBye(code, seat) {
    var u = {};
    u['presence/' + seatKey(seat) + '/beat'] = TS;
    u['presence/' + seatKey(seat) + '/bye'] = TS;
    // keepalive: the page is going away, the request still has to leave
    return api('PATCH', '/rooms/' + code, u, false, true);
  }

  /* ---------- live updates ---------- */
  function subscribe(code, onData, onGone) {
    var es = null, timer = null, alive = true, last = null;
    var lastAt = Date.now(), streamOpen = false, wd = null, reopenT = null, reopening = false;
    function emit(room) { last = room; lastAt = Date.now(); onData(room); }
    function pull() {
      if (!alive) return;
      get(code).then(function (room) {
        if (room === null) { onGone && onGone(); return; }
        emit(room);
      }).catch(function () {});
    }
    function kick() { clearTimeout(timer); timer = setTimeout(pull, 40); }
    /* the live stream already says what changed, so a move does not need a
       second round trip: fold the change into the room we hold and show it */
    function putPath(obj, path, val) {
      var parts = String(path).split('/').filter(function (p) { return p !== ''; });
      var node = obj, i;
      for (i = 0; i < parts.length - 1; i++) {
        if (!node[parts[i]] || typeof node[parts[i]] !== 'object') node[parts[i]] = {};
        node = node[parts[i]];
      }
      var key = parts[parts.length - 1];
      if (!key) return;
      if (val === null) delete node[key]; else node[key] = val;
    }
    function fold(e) {
      if (!last) { kick(); return; }
      var msg = null;
      try { msg = JSON.parse(e.data); } catch (err) { kick(); return; }
      if (!msg || typeof msg.path !== 'string') { kick(); return; }
      if ((msg.path === '/' || msg.path === '') && msg.data === null) { onGone && onGone(); return; }
      var copy;
      try { copy = JSON.parse(JSON.stringify(last)); } catch (err) { kick(); return; }
      if (msg.path === '/' || msg.path === '') {
        if (!msg.data || typeof msg.data !== 'object') { kick(); return; }
        // a root patch carries either plain keys or "board/4"-style paths: fold both
        Object.keys(msg.data).forEach(function (k) { putPath(copy, k, msg.data[k]); });
      } else {
        putPath(copy, msg.path.replace(/^\//, ''), msg.data);
      }
      emit(copy);
    }
    /* a phone sleeps, a tab goes to the background, a network blips: the live
       stream can die without saying so. Nothing here may leave a player on a
       board that the other side cannot see, so the room is re-read on a timer
       and the stream is rebuilt whenever it looks dead. */
    function reopenSoon() {
      if (!alive || reopening) return;
      reopening = true;
      clearTimeout(reopenT);
      reopenT = setTimeout(function () {
        reopening = false;
        if (!alive || streamOpen) return;
        try { es && es.close(); } catch (e) {}
        open().catch(function () { reopenSoon(); });
      }, 1200);
    }
    function watchdog() {
      if (!alive) return;
      var idle = Date.now() - lastAt;
      /* a stream can go quiet without dying: if nothing has arrived for a moment,
         read the room instead of waiting for it. The board is the truth, and a
         player must never sit on a stale one because a socket looked fine. */
      if (idle > 1500) {
        pull();                        // the server's truth, whether or not the stream is alive
        if (!streamOpen) reopenSoon();
      }
    }
    async function open() {
      var a = await auth();
      if (!alive) return;
      es = new EventSource(DB + '/rooms/' + code + '.json?auth=' + encodeURIComponent(a.idToken));
      ['put', 'patch'].forEach(function (ev) { es.addEventListener(ev, fold); });
      es.addEventListener('cancel', function () { onGone && onGone(); });
      es.addEventListener('auth_revoked', function () {
        streamOpen = false;
        try { es.close(); } catch (e) {}
        refresh().then(function () { if (alive) open(); }).catch(function () { reopenSoon(); });
      });
      es.onopen = function () { streamOpen = true; lastAt = Date.now(); pull(); };
      es.onerror = function () {
        streamOpen = false;
        reopenSoon();
      };
    }
    open().catch(function () { reopenSoon(); });
    pull();
    wd = setInterval(watchdog, 1000);
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') watchdog();     // back from the background: catch up now
      });
    }
    return {
      stop: function () {
        alive = false;
        clearTimeout(timer); clearTimeout(reopenT); clearInterval(wd);
        try { es && es.close(); } catch (e) {}
      }
    };
  }

  /* ---------- the shared clock: a room countdown must not run on each device's own time ---------- */
  var srvOff = 0, clockPrimed = false, clockWaiters = [], clockSettled = false;
  /* every shared moment in a room is a server timestamp, so each device has to
     know how far its own clock is from the server's before it reads one */
  function settleClock() {
    if (clockSettled) return;
    clockSettled = true;
    var w = clockWaiters; clockWaiters = [];
    w.forEach(function (fn) { try { fn(); } catch (e) {} });
  }
  function primeClock() {
    if (clockPrimed) return clockReady();
    clockPrimed = true;
    var done = function () { settleClock(); };
    fetch(DB + '/.info/serverTimeOffset.json').then(function (r) { return r.json(); })
      .then(function (v) { if (typeof v === 'number' && isFinite(v)) srvOff = v; })
      .catch(function () {})
      .then(done, done);
    setTimeout(done, 2500);            // never hang on it: the offset is a correction, not a gate
    return clockReady();
  }
  function clockReady() {
    if (clockSettled) return Promise.resolve(srvOff);
    return new Promise(function (res) { clockWaiters.push(function () { res(srvOff); }); });
  }
  function nowMs() { return Date.now() + srvOff; }
  function setStart(code, ts) { return api('PUT', '/rooms/' + code + '/startAt', ts); }
  /* «لعبة تانية» in a room: the new game and the fresh start time land together, so both
     sides move to the rules screen at the same moment */
  function startNewGame(code, game, ts) {
    return api('PATCH', '/rooms/' + code, { game: game, startAt: ts, pick: null }).catch(function (e) {
      if (!e || !e.denied) throw e;
      // rules that do not know startAt yet: switch the game anyway, the countdown falls back
      return api('PATCH', '/rooms/' + code, { game: game, pick: null });
    });
  }
  /* either player can open the room's game picker; both sides see it and wait there */
  function setPick(code, v) { return api('PUT', '/rooms/' + code + '/pick', !!v); }
  /* the host changes the room's game in place: the code stays the same */
  function setGame(code, game) { return api('PATCH', '/rooms/' + code, { game: game, pick: null }); }

  /* ---------- session helpers ---------- */
  function rememberRoom(v) { writeLS(RKEY, v); }
  function lastRoom() { return readLS(RKEY); }

  return {
    auth: auth, uid: function () { return s && s.uid; },
    create: create, join: join, get: get, memSet: memSet, memReset: memReset, move: move, round: round, finish: finish, finishStrict: finishStrict, react: react,
    rematch: rematch, close: close, subscribe: subscribe,
    presence: presence, presenceBye: presenceBye,
    setStart: setStart, startNewGame: startNewGame, setPick: setPick, setGame: setGame,
    primeClock: primeClock, clockReady: clockReady, nowMs: nowMs,
    rememberRoom: rememberRoom, lastRoom: lastRoom
  };
})();
