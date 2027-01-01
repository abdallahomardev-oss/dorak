/* دورك — XO, local two-player build.
   Screens are static markup; this file only wires state and input.
   Room/transport is isolated in state.room so a real backend can replace it later. */
(function () {
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var MEKEY = 'dorak.me';
  function readMine() {
    try { var v = JSON.parse(localStorage.getItem(MEKEY) || 'null');
      if (v && typeof v.name === 'string') return { name: v.name, gender: (v.gender === 'm' || v.gender === 'f') ? v.gender : null };
    } catch (e) {}
    return { name: '', gender: null };
  }
  function writeMine(v) {
    try { localStorage.setItem(MEKEY, JSON.stringify({ name: (v.name || '').slice(0, 24), gender: v.gender || null })); } catch (e) {}
  }
  var state = {
    me: readMine(),
    opp: { name: '', gender: null },
    join: readMine(),   // the guest's own name/gender while filling the join form: never from the room
    joinGame: null,     // the game the room we are joining is set to; null until the room answers
    room: { code: null, open: false, mode: 'local', role: 'host', sub: null, data: null },
    game: null,          // chosen on the create / local screens; never defaulted
    score: [0, 0],
    match: null,
    seat: 0,            // 0 = host/X, 1 = guest/O
    mem: null,          // matching pairs round: deck, open cards, collected pairs, turn
    memDone: false,
    starter: 0,         // seat that opened the round on the table now
    nextStarter: null,  // winner opens the next round; a draw hands it to the other seat
    netMoves: 0,
    roundBase: 0,        // rounds already on the server when this round began: both sides write the same index
    roundDone: false,
    sending: false,
    reactSeeded: false,
    pendingMove: null,
    endToken: 0,
    screen: 'home'
  };

  var XSVG = '', OSVG = '';

  /* ---------- which games are on ----------
     The five other games stay in the markup. Flip a flag to bring one back:
     no markup or CSS change is needed. HOME_GAMES shows the games block on
     the home screen again. */
  var GAMES = { xo: true, four: false, rps: false, truth: false, ships: false, mem: true };
  var HOME_GAMES = true;
  /* same-device play needs no reactions: hide the bar, keep the markup */
  var LOCAL_REACTIONS = false;
  function applyGames() {
    $$('#home-games [data-game], #scr-create .list [data-game]').forEach(function (el) {
      el.hidden = !GAMES[el.dataset.game];
    });
    var box = $('#home-games');
    if (box) box.hidden = !HOME_GAMES;
  }

  /* ---------- screens ---------- */
  function show(id) {
    state.screen = id;
    $$('.scr').forEach(function (s) { s.classList.toggle('on', s.id === 'scr-' + id); });
    if (id === 'local') { syncLocalForm(); }
    if (id === 'create') { syncCreate(); setTimeout(function () { var i = $('#scr-create input.nmin'); if (i) i.focus(); }, 60); }
    if (id === 'join') { syncJoin(); setTimeout(function () { var i = $('#scr-join input.nmin'); if (i) i.focus(); }, 60); }
    if (id === 'wait') { syncWait(); }
    if (id === 'roompick') { syncRoomPick(); }
    if (id === 'mem') {
      warmMem();
      memBuild(); wireReact($('#scr-mem .rrow'));
      var memBar = $('#scr-mem .rrow');
      var memLocal = state.room.mode === 'local';
      if (memBar) memBar.hidden = memLocal;
      $('#scr-mem').classList.toggle('no-react', memLocal);
      memRender();
    }
    if (id === 'play') {
      bubTopCache = null; boardKey = '';
      var localMode = state.room.mode === 'local';
      var hideBar = localMode && !LOCAL_REACTIONS;
      var playScr = $('#scr-play');
      var bar = $('#scr-play .rrow');
      if (playScr) playScr.classList.toggle('no-react', hideBar);
      if (bar) bar.hidden = hideBar;
      renderBoard();
    }
  }

  function initial(name) { return (name || '؟').trim().charAt(0); }

  /* a name is a first name: 12 characters at most, counted as characters the way
     a phone counts them (an emoji is one, not two), and the field stops taking
     input at the limit instead of accepting it and refusing it later */
  var NAME_MAX = 12;
  function nameChars(v) { return Array.from(String(v || '')); }
  function capName(el) {
    if (!el || el.dataset.capped === '1') return;
    el.dataset.capped = '1';
    el.addEventListener('input', function () {
      var a = nameChars(el.value);
      if (a.length > NAME_MAX) {
        var cut = a.slice(0, NAME_MAX).join('');
        el.value = cut;
        try { el.setSelectionRange(cut.length, cut.length); } catch (e) {}
      }
    });
  }
  function wireNameInputs() {
    $$('input.nmin, #lp1, #lp2').forEach(capName);
  }

  /* ---------- home ---------- */
  var typed = '';
  function renderCodeBoxes() {
    var boxes = $$('#scr-home .coderow .codebox');
    boxes.forEach(function (b) {
      var spans = $$('span', b);
      spans.forEach(function (s, i) { s.textContent = typed[i] || ''; s.classList.toggle('filled', !!typed[i]); });
      var first = spans[0];
      if (first) first.classList.toggle('cur', typed.length === 0);
    });
    var go = $('#scr-home .codego');
    if (go) go.classList.toggle('off', typed.length !== 4);
  }
  function wireHome() {
    var home = $('#scr-home');
    var codeIn = $('#scr-home .codein');
    /* the four dashed boxes are the look; a real input sits on top of them so a
       phone opens its keyboard when the row is tapped */
    function readCode() {
      var v = String(codeIn.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      if (codeIn.value !== v) {
        codeIn.value = v;
        try { codeIn.setSelectionRange(v.length, v.length); } catch (e) {}
      }
      typed = v;
      renderCodeBoxes();
    }
    if (codeIn) {
      codeIn.value = typed;
      codeIn.addEventListener('input', readCode);
      ['keyup', 'change', 'paste', 'cut'].forEach(function (ev) {
        codeIn.addEventListener(ev, function () { setTimeout(readCode, 0); });
      });
      codeIn.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); if (typed.length === 4) joinWithCode(typed); }
      });
      var box = $('#scr-home .codebox');
      if (box) box.addEventListener('click', function () { codeIn.focus(); });
    }
    // desktop keeps working: typing on the home screen lands in the code
    document.addEventListener('keydown', function (e) {
      if (state.screen !== 'home' || !codeIn) return;
      var t = e.target;
      if (t === codeIn || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'))) return;
      if (/^[a-zA-Z0-9]$/.test(e.key)) {
        e.preventDefault(); codeIn.focus();
        codeIn.value = (typed + e.key).slice(0, 4); readCode();
      } else if (e.key === 'Backspace') {
        e.preventDefault(); codeIn.focus();
        codeIn.value = typed.slice(0, -1); readCode();
      } else if (e.key === 'Enter' && typed.length === 4) {
        joinWithCode(typed);
      }
    });
    var go = $('#scr-home .codego');
    if (go) go.addEventListener('click', function () { if (typed.length === 4) joinWithCode(typed); });
    var create = $('#scr-home .primary');
    if (create) create.addEventListener('click', function () { state.room.mode = 'online'; state.game = null; show('create'); });
    var local = $('#home-local');
    if (local) local.addEventListener('click', function () { state.room.mode = 'local'; state.game = null; show('local'); });
    renderCodeBoxes();
  }
  function homeErr(msg) {
    var el = $('#home-err');
    if (!el) return;
    if (!msg) { el.hidden = true; return; }
    el.lastChild.textContent = ' ' + msg;
    el.hidden = false;
  }
  function joinErr(msg) {
    var el = $('#join-err');
    if (!el) return;
    if (!msg) { el.hidden = true; return; }
    el.lastChild.textContent = ' ' + msg;
    el.hidden = false;
  }
  function busy(btn, on, label) {
    if (!btn) return;
    if (on) {
      btn.dataset.label = btn.dataset.label || btn.textContent.trim();
      btn.classList.add('busy');
      btn.textContent = label || 'بيحمل…';
    } else {
      btn.classList.remove('busy');
      if (btn.dataset.label) btn.textContent = btn.dataset.label;
    }
  }
  function joinWithCode(code) {
    homeErr(null);
    if (state.homeBusy) return;
    var go = $('#scr-home .codego');
    state.homeBusy = true;
    if (go) go.classList.add('off');
    function done(msg) {
      state.homeBusy = false;
      if (go) go.classList.remove('off');
      if (msg) homeErr(msg);
    }
    // look the room up first: a dead code must say so here, not in a dead join screen
    Net.auth().then(function () { return Net.get(code); }).then(function (room) {   // room is the room snapshot
      if (!room) { done('الكود غلط أو الغرفة اتقفلت'); return; }
      done(null);
      state.room.code = code;
      state.room.mode = 'online';
      state.room.role = 'guest';
      state.room.open = false;
      state.joinGame = room.game === 'mem' ? 'mem' : 'xo';   // the room decides the game, not a default
      state.game = state.joinGame;
      show('join');
      watchJoinRoom(code);
    }, function (e) {
      done(netErrText(e));
    });
  }

  function seatKey(seat) { return seat === 1 ? 'guest' : 'host'; }
  /* how long a seat has been left for good: the same number the rules use */
  var STALE_MS = 90000;
  function presenceGone(room, seat) {
    var node = (room && room.presence && room.presence[seatKey(seat)]) || null;
    if (!node || typeof node.beat !== 'number') return false;      // no heartbeat known: never guess
    var now = Net.nowMs();
    var since = now - node.beat;
    if (typeof node.bye === 'number' && node.bye >= node.beat) since = now - node.bye;
    return since >= STALE_MS;
  }
  /* a room nobody is in: its creator has been gone for a while and no guest is
     there either. Same 90s the rules use, and the room has to be old enough for
     the rules to let anyone clear it. */
  function deadRoom(room) {
    if (!room || typeof room.createdAt !== 'number') return false;
    if (Net.nowMs() - room.createdAt < 120000) return false;
    if (!presenceGone(room, 0)) return false;
    if (room.guest && !presenceGone(room, 1)) return false;
    return true;
  }

  /* ---------- game info ---------- */
  /* ---------- create ---------- */
  function syncCreate() {
    var name = $('#scr-create input.nmin');
    if (name && document.activeElement !== name && name.value !== (state.me.name || '')) name.value = state.me.name || '';
    $$('#scr-create .gopt').forEach(function (p) { p.classList.toggle('on', p.dataset.g === state.me.gender); });
    $$('#scr-create .list .row').forEach(function (r) { r.classList.toggle('on', r.dataset.game === state.game); });
    var btn = $('#scr-create .bottom .primary');
    if (btn) btn.classList.toggle('off', !(state.me.name && state.me.gender && state.game));
  }
  function wireCreate() {
    var name = $('#scr-create input.nmin');
    if (name) name.addEventListener('input', function () { state.me.name = name.value.trim(); syncCreate(); });
    $$('#scr-create .gopt').forEach(function (p) {
      p.dataset.g = p.textContent.trim() === 'بنت' ? 'f' : 'm';
      p.addEventListener('click', function () { state.me.gender = p.dataset.g; syncCreate(); });
    });
    $$('#scr-create .list .row').forEach(function (r) {
      r.addEventListener('click', function () {
        if (r.hidden) return;
        state.game = r.dataset.game;
        syncCreate();
      });
    });
    var back = $('#scr-create .top .back');
    if (back) back.addEventListener('click', function () { show('home'); });
    var btn = $('#scr-create .bottom .primary');
    if (btn) btn.addEventListener('click', function () {
      if (!(state.me.name && state.me.gender && state.game)) return;
      writeMine(state.me);
      if (btn.dataset.busy) return;
      btn.dataset.busy = '1';
      busy(btn, true, 'بنجهز الغرفة…');
      createRoom().then(function () {
        delete btn.dataset.busy;
        busy(btn, false);
      }, function (e) {
        delete btn.dataset.busy;
        busy(btn, false);
        show('home'); homeErr(netErrText(e));
      });
    });
  }
  function makeCode() {
    var A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = '';
    for (var i = 0; i < 4; i++) s += A.charAt(Math.floor(Math.random() * A.length));
    return s;
  }

  /* ---------- online room (Firebase RTDB) ---------- */
  function joinErrText(e) {
    if (e && e.notfound) return 'الكود غلط أو الغرفة اتقفلت';
    if (e && e.full) return 'الغرفة فيها اتنين خلاص';
    if (e && (e.timeout || e.status === 0)) return 'النت بطيء، جرّب تاني';
    return 'مش قادر أوصل، جرّب تاني';
  }
  function netErrText(e) {
    if (e && e.full) return 'الغرفة فيها اتنين خلاص';
    if (e && e.notfound) return 'الكود غلط أو الغرفة اتقفلت';
    return 'مش قادر أوصل، جرّب تاني';
  }
  /* one clean transition: the create screen keeps its busy button until the room
     really exists, then a single move to the waiting screen with the final code */
  function createRoom() {
    var me = state.me, game = state.game;
    state.room = { code: null, open: false, mode: 'online', role: 'host', sub: null, data: null };
    state.freshRoom = false;
    state.seat = 0;
    state.score = [0, 0];
    state.roundDone = false;
    state.match = null;
    return Net.auth().then(function () {
      return new Promise(function (resolve, reject) {
        var tries = 0;
        (function attempt() {
          var code = makeCode();               // a collided code is never shown: we just try another
          Net.create(code, me, game).then(function () {
            state.room.code = code;
            state.room.open = true;
            Net.rememberRoom({ code: code });
            show('wait');
            syncWait();
            setTimeout(function () { openRoom(); }, 0);   // listen after the screen is drawn
            resolve();
          }).catch(function (e) {
            if (e && e.denied && ++tries < 6) return attempt();
            Net.rememberRoom(null);
            state.room = { code: null, open: false, mode: 'local', role: 'host', sub: null, data: null };
            reject(e);
          });
        })();
      });
    });
  }
  function joinRoom() {
    var code = state.room.code;
    stopJoinWatch();
    var mine = { name: state.join.name, gender: state.join.gender };   // the guest's own name, not the host's
    var game = state.joinGame === 'mem' ? 'mem' : 'xo';                // the room's game, never a default
    function takeSeat() {
      // take the seat first: one round trip instead of two. Only a refusal needs
      // the extra read, to tell "no such room" from "someone is already in it".
      return Net.join(code, mine).catch(function (e) {
        return Net.get(code).then(function (room) {
          if (!room) { var nf = new Error('notfound'); nf.notfound = true; throw nf; }
          if (room.guest && room.guest.uid === Net.uid()) return null;   // already ours
          var f = new Error('full'); f.full = true; throw f;
        }, function () { throw e; });
      }).then(function () { return 'guest'; });
    }
    /* a room whose creator closed the browser and that nobody else is in can never
       start again, and its code would stay taken for good: no client is left in it
       to clear it. So the player who types the code clears it and takes the code
       over as a fresh room of their own. This is the one place a dead room is
       cleaned up, because it is the first moment anyone is there to do it. */
    function takeOver() {
      return Net.close(code).then(function () {
        return Net.create(code, mine, game).then(function () { return 'host'; });
      }).catch(function () {
        return takeSeat();                  // the server did not let us clear it: join as usual
      });
    }
    return Net.auth().then(function () { return Net.get(code); }).then(function (room) {
      if (!room) { var nf = new Error('notfound'); nf.notfound = true; throw nf; }
      return deadRoom(room) ? takeOver() : takeSeat();
    }).then(function (role) {
      state.me = mine;
      writeMine(mine);
      state.room = { code: code, open: true, mode: 'online', role: role, sub: null, data: null };
      state.seat = role === 'host' ? 0 : 1;
      state.game = game;
      state.roundDone = false;
      state.match = null;
      state.score = [0, 0];
      state.starter = 0;
      state.optScore = false;
      state.endToken = (state.endToken || 0) + 1;
      state.freshRoom = role === 'host';    // an old dead code taken over: say so on the waiting screen
      Net.rememberRoom({ code: code });
      try { history.replaceState(null, '', location.pathname); } catch (e) {}
      // never open a board here: the room's game decides what comes next, and the
      // countdown screen sits between joining and the board
      show('wait');
      syncWait();
      setTimeout(function () { openRoom(); }, 0);
    });
  }
  function openRoom() {
    stopRoom();
    state.roundBegun = false;
    resetCd();
    Net.primeClock();
    var code = state.room.code;
    state.room.sub = Net.subscribe(code, function (room) {
      if (!state.room || state.room.code !== code) return;      // a late message from a room we already left
      applyRoom(room);
    }, function () {
      if (!state.room || state.room.code !== code) return;
      gone();
    });
    startBeat(code, state.seat);
    presStart();
  }
  function stopRoom() {
    if (state.room.sub) { state.room.sub.stop(); state.room.sub = null; }
    stopBeat();
    presStop();
  }
  function gone() {
    if (!state.room.code) return;        // I closed it myself: leaveRoom already moved on
    cancelPending();
    resetCd();
    stopRoom();
    Net.rememberRoom(null);
    state.room = { code: null, open: false, mode: 'local', role: 'host', sub: null, data: null };
    state.reactSeeded = false;
    lastReact = null;
    closedSay(null);
    show('closed');
  }
  function leaveRoom(closeIt) {
    var code = state.room.code;
    cancelPending();
    resetCd();
    state.roundBegun = false;
    stopRoom();
    Net.rememberRoom(null);
    state.room = { code: null, open: false, mode: 'local', role: 'host', sub: null, data: null };
    if (closeIt && code) { Net.close(code).catch(function () {}); }
    show('home');          // you closed it yourself; «الغرفة اتقفلت» is for the one left behind
  }

  /* ---------- presence: who is still in the room ----------
     Every player writes a heartbeat, and Firebase stamps the time itself, so
     neither device's clock decides who is still there. Nobody has to write on
     the way out: going is the beat that never comes. A beat is one small write
     every few seconds; the moment it stops the other side can tell. */
  var BEAT_MS = 4000;                    // how often a player says «انا هنا»
  var LEFT_MS = 60000;                   // gone this long and the other player is told
  var WAIT_CLOSE_MS = 5 * 60 * 1000;     // an empty room closes itself so the code frees up
  var beatTimer = null, beatCode = null, beatSeat = 0;
  var presTimer = null, presShown = false, presDismissed = false;
  var aloneSince = 0, sawOther = false, closingRoom = false;

  function beatNow() {
    if (!beatCode) return;
    Net.presence(beatCode, beatSeat).then(function () {}, function (e) {
      if (!e || !e.denied) return;         // a blip is the next beat's problem
      /* the published rules do not know presence yet: stop knocking instead of
         writing a refused request every four seconds until the page reloads */
      if (beatTimer) { clearInterval(beatTimer); beatTimer = null; }
      if (window.console) console.warn('presence refused by the rules — publish rules.json');
    });
  }
  function startBeat(code, seat) {
    stopBeat();
    beatCode = code;
    beatSeat = seat === 1 ? 1 : 0;
    beatNow();
    beatTimer = setInterval(beatNow, BEAT_MS);
  }
  function stopBeat() {
    if (beatTimer) { clearInterval(beatTimer); beatTimer = null; }
    beatCode = null;
  }
  /* the other seat's presence: { beat, bye } in the server's milliseconds */
  function otherPresence() {
    var p = (state.room.data && state.room.data.presence) || {};
    return p[state.seat === 1 ? 'host' : 'guest'] || null;
  }
  /* how long the other player has been gone in ms, or -1 when that is not known */
  function goneFor() {
    var node = otherPresence();
    if (!node || typeof node.beat !== 'number') return -1;
    var now = Net.nowMs();
    var since = now - node.beat;
    /* a goodbye written on the way out is never older than the beat it came with,
       so a player who comes back is present again on the next beat alone */
    if (typeof node.bye === 'number' && node.bye >= node.beat) since = now - node.bye;
    return since < 0 ? 0 : since;
  }
  function presStart() {
    presStop();
    presShown = false; presDismissed = false;
    aloneSince = 0; sawOther = false; closingRoom = false;
    hidePresence(); hideWaitLeft();
    presTimer = setInterval(presTick, 1000);
    presTick();
  }
  function presStop() {
    if (presTimer) { clearInterval(presTimer); presTimer = null; }
  }
  function presTick() {
    if (!state.room || state.room.mode !== 'online' || !state.room.code) return;
    var gone = goneFor();
    var left = gone >= LEFT_MS;
    var board = state.screen === 'play' || state.screen === 'mem';
    if (!left && gone >= 0) presDismissed = false;      // back on the air: the next absence asks again
    if (left && board && !presDismissed) {
      if (!presShown) showPresence();
    } else if (presShown) {
      hidePresence();
      if (board && !left) bubble('رجع تاني');   // came back: the board carries on where it was
    }
    waitTick(gone, left);
  }
  /* the waiting screen: nobody joined, or the other player left before the start */
  function waitTick(gone, left) {
    if (state.screen !== 'wait') { aloneSince = 0; sawOther = false; hideWaitLeft(); return; }
    var room = state.room.data || {};
    var otherThere = state.seat === 0 ? (!!room.guest && !left) : !left;
    if (otherThere) { sawOther = true; aloneSince = 0; hideWaitLeft(); return; }
    if (!aloneSince) aloneSince = Net.nowMs();
    if (sawOther) showWaitLeft();
    if (Net.nowMs() - aloneSince >= WAIT_CLOSE_MS) closeEmptyRoom();
  }
  function closeEmptyRoom() {
    if (closingRoom) return;
    closingRoom = true;
    var code = state.room.code;
    stopRoom();
    Net.rememberRoom(null);
    state.room = { code: null, open: false, mode: 'local', role: 'host', sub: null, data: null };
    if (code) Net.close(code).catch(function () {});   // the code goes back to the pool
    closedSay('الغرفة قعدت فاضية، فقفلناها. اعمل غرفة جديدة وابعت الكود بسرعة.');
    show('closed');
  }
  function showPresence() {
    var el = $('#presence');
    if (!el) return;
    var opp = state.opp || {};
    var fem = opp.gender === 'f';
    var q = $('#presence-q'), s = $('#presence-s');
    if (q) q.textContent = (opp.name || 'صاحبك') + (fem ? ' خرجت' : ' خرج');
    if (s) s.textContent = fem
      ? 'الغرفة لسه مفتوحة. لو رجعت، اللعب يكمل من مكانه.'
      : 'الغرفة لسه مفتوحة. لو رجع، اللعب يكمل من مكانه.';
    el.hidden = false;
    presShown = true;
  }
  function hidePresence() {
    var el = $('#presence');
    if (el) el.hidden = true;
    presShown = false;
  }
  function showWaitLeft() {
    var el = $('#wait-left');
    if (!el) return;
    var opp = state.opp || {};
    var t = $('#wait-left-t');
    if (t) t.textContent = (opp.name || 'صاحبك') + (opp.gender === 'f' ? ' خرجت' : ' خرج') +
      ' قبل ما نبدأ. ابعت الكود لحد تاني، أو سيبها هتقفل لوحدها.';
    el.hidden = false;
  }
  function hideWaitLeft() {
    var el = $('#wait-left');
    if (el) el.hidden = true;
  }
  function closedSay(txt) {
    var el = $('#scr-closed .sub');
    if (el) el.textContent = txt || 'مفيش حد جوه الغرفة دلوقتي.';
  }
  function wirePresence() {
    var w = $('#presence-wait'), h = $('#presence-home');
    if (w) w.addEventListener('click', function () {
      hidePresence();
      presDismissed = true;          // they chose to wait: do not ask again for this same absence
    });
    if (h) h.addEventListener('click', function () { hidePresence(); leaveRoom(true); });
  }
  function scoreOf(room) {
    var x = 0, o = 0, rounds = room.rounds || {};
    Object.keys(rounds).forEach(function (k) {
      var w = rounds[k] && rounds[k].winner;
      if (w === 'X') x++; else if (w === 'O') o++;
    });
    return state.seat === 0 ? [x, o] : [o, x];
  }
  function writeRound(w) {
    // both players see the same round, so both must aim at the same slot: the
    // slot this round started from, not however many are there when we write
    var idx = state.roundBase || 0;
    var tries = 0, done = false, ftries = 0;
    // a reset (rematch) is only allowed once the room says it is finished, so
    // that write is as load-bearing as the round itself
    function ensureFinished() {
      if (!state.room || !state.room.code) return;
      if ((state.room.data || {}).finished === true) return;
      Net.finishStrict(state.room.code).then(function () {
        if (state.room && state.room.code) state.room.data = state.room.data || {};
      }).catch(function () {
        if (ftries++ >= 12) return;
        setTimeout(ensureFinished, Math.min(4000, 500 * Math.pow(2, Math.min(ftries - 1, 4))));
      });
    }
    function go() {
      if (done || !state.room || !state.room.code) return;
      var room = state.room.data || {};
      if (room.rounds && room.rounds[idx]) { done = true; ensureFinished(); return; }   // already on the server
      var p = w ? Net.round(state.room.code, idx, w.player === 0 ? 'X' : 'O', w.line)
                : Net.finishStrict(state.room.code);
      p.then(function () { done = true; ensureFinished(); }).catch(function (e) {
        if (tries++ >= 10) { if (window.console) console.warn('round write gave up', e && (e.status || e.message)); return; }
        setTimeout(go, Math.min(4000, 400 * Math.pow(2, Math.min(tries - 1, 4))));
      });
    }
    go();
  }
  // the end is decided on the board we can see, in the same frame; the server
  // write follows in the background and never takes the screen back
  function settleEnd(w) {
    var m = state.match;
    if (!m) return;
    m.over = true;
    m.winner = w ? w.player : null;
    m.line = w ? w.line : null;
    m.endedAt = Date.now();
    if (!state.roundDone) {
      state.roundDone = true;
      // next round: the winner starts; after a draw the start swaps
      state.nextStarter = w ? (w.player === 0 ? 0 : 1) : (state.starter === 1 ? 0 : 1);
      var roundsOnServer = Object.keys((state.room.data && state.room.data.rounds) || {}).length;
      var alreadyCounted = roundsOnServer > (state.roundBase || 0);   // the other side's write got here first
      if (w && !alreadyCounted) {
        state.score[(w.player === state.seat) ? 0 : 1] += 1;   // score is seat-ordered: me first
        if (state.room.mode === 'online') {
          state.optScore = true;
          state.optBase = roundsOnServer;
        }
      }
      if (state.room.mode === 'online') writeRound(w);
      renderBoard();                     // the score and the winning line show at once
    }
    // the win is settled now; the board keeps the winning mark on screen for a
    // beat so the player sees it land before the result screen takes over
    var t = state.endToken = (state.endToken || 0) + 1;
    setTimeout(function () {
      if (state.endToken === t && state.screen === 'play') showEnd();
    }, 550);
  }
  function applyRoom(room) {
    if (!room) { gone(); return; }
    state.room.data = room;
    state.sending = false;
    // reactions: adopt what is already there on the first snapshot, then show
    // anything that changes, whoever sent it
    if (!state.reactSeeded) {
      state.reactSeeded = true;
      lastReact = (room.react && room.react.at) || null;
    } else if (room.react && room.react.at && room.react.at !== lastReact) {
      lastReact = room.react.at;
      bubble(room.react.text, !!room.react.ph);
    }
    var host = room.host || {}, guest = room.guest || {};
    var mine = state.seat === 0 ? host : guest;
    var theirs = state.seat === 0 ? guest : host;
    if (mine && mine.name) state.me = { name: mine.name, gender: mine.gender };
    var roomGame = room.game === 'mem' ? 'mem' : 'xo';   // a room with no game field is an XO room
    {
      if (state.game && state.game !== roomGame) {
        // the room picked another game: both sides start it from scratch
        state.game = roomGame;
        state.roundBegun = false;
        state.score = [0, 0];
        state.match = null;
        state.mem = null; state.memDealing = false; state.memDone = false; state.memRevealing = false; state.memGot = {}; memAnimated = '';
        state.roundDone = false; state.nextStarter = null; state.starter = 0;
        state.netMoves = 0; state.optScore = false;
        state.roundBase = Object.keys((state.room.data && state.room.data.rounds) || {}).length;
        stopCd(); cdUntil = 0; cdAsked = false; cdFallback = false;
        state.staleStart = true;         // the old round's start time must not start the new game at once
        if (state.screen !== 'wait') show('wait'); else syncWait();
      } else {
        state.game = roomGame;
      }
    }
    if (!room.guest) {
      state.opp = { name: '', gender: null };
      state.netMoves = 0;
      // the host may be alone on the picker while changing the game: do not pull him back
      if (state.screen === 'wait') syncWait();
      else if (state.screen !== 'roompick') show('wait');
      return;
    }
    state.opp = { name: theirs.name || '', gender: theirs.gender || null };
    /* the pairs deck is dealt as soon as the room is known to be a pairs room with
       both players in it - during the countdown, not when the countdown ends, so
       both devices already hold it at the shared start moment */
    if (roomGame === 'mem' && !state.roundBegun && state.seat === 0 && !state.memDealing &&
        !(room.mem && room.mem.deck) && !(state.mem && state.mem.deck)) {
      state.memDealing = true;
      memDeal(0);
    }
    // the room opened the game picker: both sides sit on it together
    if (room.pick === true && (state.screen === 'end' || state.screen === 'memend')) {
      syncRoomPick(); show('roompick');
    }
    // while the room is picking the next game, snapshots must not drag anyone onto the board
    if (state.screen === 'roompick' && state.game === roomGame) return;
    if (!state.roundBegun) {
      var startAt = room.startAt || 0;
      if (state.staleStart) {
        if (startAt && startAt > Net.nowMs()) state.staleStart = false;   // the fresh shared start time arrived
        else startAt = 0;                                                 // ignore the one from the round we left
      }
      if (startAt) {
        cdUntil = startAt;
      } else if (!cdFallback) {
        // the host stamps the shared start time; both sides count from that one number
        if (state.seat === 0 && !cdAsked) {
          cdAsked = true;
          // stamp the one shared moment only once this device knows its clock offset
          Net.clockReady().then(function () {
            return Net.setStart(state.room.code, Net.nowMs() + CD_MS);
          }).catch(function () {});
        }
        if (!cdWait) {
          cdWait = setTimeout(function () {
            cdWait = null;
            if (!(state.room.data && state.room.data.startAt)) {
              // only if the shared stamp really never arrived: both sides still count
              // from the server clock, so they stay within a few milliseconds
              cdFallback = true;
              Net.clockReady().then(function () {
                cdUntil = Net.nowMs() + CD_MS;
                if (state.room.data) applyRoom(state.room.data);
              });
            }
          }, 6000);
        }
        if (state.screen !== 'wait') show('wait'); else syncWait();
        return;
      }
      if (cdLeft() > 0) {
        if (state.screen !== 'wait') show('wait'); else syncWait();
        Net.clockReady().then(function () { if (cdUntil) runCd(cdUntil); });   // draw only with the offset known
        return;
      }
      state.roundBegun = true;
      stopCd();
    }
    if (room.game === 'mem') { applyMemRoom(room); return; }
    var srvScore = scoreOf(room);
    if (state.optScore) {
      // the round we just won may not be on the server yet: do not drop it
      if (Object.keys(room.rounds || {}).length > (state.optBase || 0)) state.optScore = false;
      else srvScore = [Math.max(srvScore[0], state.score[0]), Math.max(srvScore[1], state.score[1])];
    }
    state.score = srvScore;
    var moves = room.moves || 0;
    var start = room.start === 1 ? 1 : 0;      // who opened this round (0 unless the room says otherwise)
    state.starter = start;
    var cells = [];
    for (var i = 0; i < 9; i++) {
      var v = room.board && room.board[i];
      cells.push(v === 'X' ? 0 : (v === 'O' ? 1 : null));
    }
    var w = XO.winnerOf(cells);
    var full = cells.every(function (c) { return c !== null; });
    var fresh = (moves === 0 && state.netMoves !== 0);
    state.netMoves = moves;
    var m = state.match;
    if (!m || fresh) { m = state.match = XO.newMatch(); }
    m.cells = cells;
    // the snapshot is proof the move landed, even if its own reply was lost:
    // without this a dropped reply would lock the board for the rest of the game
    if (state.pendingMove != null && cells[state.pendingMove] != null) cancelPending();
    // a move still waiting for the server keeps its mark on screen: a snapshot
    // that has not seen it yet must not wipe it out
    if (state.pendingMove != null && m.cells[state.pendingMove] === null) m.cells[state.pendingMove] = state.seat;
    m.turn = (moves + start) % 2;
    if (fresh) {
      state.roundBase = Object.keys(room.rounds || {}).length;
      cancelPending(); state.endToken = (state.endToken || 0) + 1;
      state.roundDone = false; state.optScore = false; m.startedAt = Date.now();
      m.over = false; m.winner = null; m.line = null;
    } else if (w) {
      m.over = true; m.winner = w.player; m.line = w.line;
    } else if (!state.roundDone) {
      m.over = !!full; m.winner = null; m.line = null;
    }
    // a finished round keeps its result: a late snapshot that has not seen the
    // winning move yet must not drop the player back onto the board
    if (state.screen === 'play' || state.screen === 'end') renderBoard();
    if (state.screen !== 'play' && state.screen !== 'end') { show('play'); }
    else if (!m.over && state.screen === 'end') { show('play'); }
    if (m.over && !state.roundDone) settleEnd(w ? { player: w.player, line: w.line } : null);
    // a snapshot that lands while the end screen is up keeps its numbers current
    if (state.screen === 'end' && m.over) {
      var nums = $$('#scr-end .score .num');
      if (nums[0]) nums[0].textContent = state.score[0];
      if (nums[1]) nums[1].textContent = state.score[1];
    }
  }
  function cancelPending() {
    state.pendingMove = null;
    state.sending = false;
    if (state.pendingTimer) { clearTimeout(state.pendingTimer); state.pendingTimer = null; }
  }
  function onlineMove(i) {
    var m = state.match;
    if (!m || m.over || state.sending || state.pendingMove != null) return;  // one move at a time
    if (m.cells[i] !== null) return;
    if (m.turn !== state.seat) return;
    state.sending = true;
    state.pendingMove = i;
    var mark = state.seat === 0 ? 'X' : 'O';
    var tries = 0;
    function paint() { var mm = state.match; if (mm && mm.cells[i] === null) { mm.cells[i] = state.seat; renderBoard(); } }
    function alive() { return state.pendingMove === i && state.room && state.room.code; }
    function stop() { cancelPending(); }
    function later() {
      if (!alive()) return;
      tries++;
      var wait = Math.min(4500, 250 * Math.pow(2, Math.min(tries - 1, 5)));
      state.pendingTimer = setTimeout(attempt, wait);
    }
    function attempt() {
      state.pendingTimer = null;
      if (!alive()) return;
      Net.get(state.room.code).then(function (room) {
        if (!alive()) return;
        if (!room) { stop(); gone(); return; }                                  // room closed
        if (room.board && room.board[i] != null) { stop(); applyRoom(room); return; }  // already settled there
        var mv = room.moves || 0;
        if (mv !== state.netMoves) {                                            // the round moved on
          var mm = state.match;
          if (!mm || mm.cells[i] === null) { stop(); applyRoom(room); return; }
        }
        state.netMoves = mv;                                                    // fresh counter, same mark
        send();
      }).catch(function () { later(); });
    }
    function send() {
      if (!alive()) return;
      Net.move(state.room.code, i, mark, state.netMoves).then(function () {
        if (!alive()) return;
        stop();                                                                 // the snapshot confirms it
      }).catch(function () { later(); });
    }
    paint();                                        // the mark shows at once, before the network
    var mm = state.match;
    var lw = mm ? XO.winnerOf(mm.cells) : null;
    var lfull = mm && mm.cells.every(function (c) { return c !== null; });
    if (lw || lfull) settleEnd(lw ? { player: lw.player, line: lw.line } : null);
    send();
  }
  function resume() {
    var last = Net.lastRoom();
    if (!last || !last.code) { show('home'); return; }
    Net.auth().then(function () { return Net.get(last.code); }).then(function (room) {
      if (!room) { Net.rememberRoom(null); show('home'); return; }
      var uid = Net.uid();
      var role = room.host && room.host.uid === uid ? 'host' : (room.guest && room.guest.uid === uid ? 'guest' : null);
      if (!role) { Net.rememberRoom(null); show('home'); return; }
      var me = role === 'host' ? room.host : room.guest;
      state.me = { name: me.name, gender: me.gender };
      state.room = { code: last.code, open: true, mode: 'online', role: role, sub: null, data: null };
      state.freshRoom = false;
      state.seat = role === 'host' ? 0 : 1;
      openRoom();
      if (!room.guest) { show('wait'); } else { applyRoom(room); }
    }).catch(function () { show('home'); });
  }

  /* ---------- waiting ---------- */
  var XO_MINI = '<svg width="24" height="24" viewBox="0 0 28 28" fill="none" stroke-linecap="round"><path d="M4 6l8 8M12 6l-8 8" stroke="#57487F" stroke-width="3"/><circle cx="19.5" cy="19.5" r="5" stroke="#1B2430" stroke-width="2.6"/></svg>';
  var MEM_MINI = '<svg width="24" height="24" viewBox="0 0 28 28" fill="none" stroke="#1B2430" stroke-width="2.3" stroke-linejoin="round"><rect x="2.5" y="6" width="13" height="18" rx="2.5"/><rect x="10" y="3" width="13" height="18" rx="2.5" fill="#FBFCFC"/><path d="M16.5 8.5l1.3 2.6 2.9.4-2.1 2 .5 2.9-2.6-1.4-2.6 1.4.5-2.9-2.1-2 2.9-.4z" fill="#57487F" stroke="#57487F" stroke-width="1.2"/></svg>';
  /* ---------- the room countdown: both devices count from the room's own startAt ---------- */
  var CD_MS = 10000;
  var cdTimer = null, cdEnd = null, cdUntil = 0, cdAsked = false, cdFallback = false, cdWait = null;
  function scheduleFlip() {
    if (cdTimer) { clearTimeout(cdTimer); cdTimer = null; }
    var left = cdLeft();
    if (left <= 0) return;
    var toNext = left - (Math.ceil(left / 1000) - 1) * 1000;   // ms until the digit itself changes
    cdTimer = setTimeout(function () { cdTimer = null; paintCd(); }, Math.max(6, toNext + 3));
  }
  function arNum(n) { return String(n).replace(/[0-9]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'[+d]; }); }
  function stopCd() {
    if (cdTimer) { clearTimeout(cdTimer); cdTimer = null; }
    if (cdEnd) { clearTimeout(cdEnd); cdEnd = null; }
    if (cdWait) { clearTimeout(cdWait); cdWait = null; }
  }
  function cdLeft() { return cdUntil - Net.nowMs(); }
  /* 10..3 «ثواني ونبدأ» / 2 «ثانيتين ونبدأ» / 1 «ثانية ونبدأ» */
  function cdWords(secs) {
    if (secs >= 3) return 'ثواني ونبدأ';
    if (secs === 2) return 'ثانيتين ونبدأ';
    return 'ثانية ونبدأ';
  }
  function paintCd() {
    var box = $('#wait-cd');
    if (!box) return;
    var left = cdLeft();
    var secs = Math.max(0, Math.ceil(left / 1000));
    box.hidden = false;
    var n = $('.n', box), t = $('.t', box);
    if (n) { n.textContent = arNum(secs); n.hidden = secs <= 2; }
    if (t) t.textContent = cdWords(secs);
    if (left <= 0) {
      stopCd();
      if (state.room.data) applyRoom(state.room.data);
      return;
    }
    scheduleFlip();                     // wake exactly on the next digit change
  }
  function runCd(until) {
    cdUntil = until;
    // every repaint is pinned to the shared moment: the digit flips and the board
    // opens on both devices within a few milliseconds of each other
    if (cdEnd) clearTimeout(cdEnd);
    cdEnd = setTimeout(function () { cdEnd = null; paintCd(); }, Math.max(0, cdLeft()) + 4);
    paintCd();
  }
  function resetCd() {
    stopCd();
    cdUntil = 0; cdAsked = false; cdFallback = false;
    var box = $('#wait-cd');
    if (box) box.hidden = true;
  }
  function syncWait() {
    var code = $('#scr-wait .code');
    if (code) code.textContent = state.room.code || '----';
    var g = state.game === 'mem' ? 'mem' : 'xo';
    var h = $('#wrules-h');
    if (h) h.innerHTML = 'قواعد ' + (g === 'mem' ? 'الصور المتطابقة' : '<span class="xo">XO</span>');
    var list = $('#wrules');
    if (list) {
      var starter = state.room.mode === 'online'
        ? (state.seat === 0 ? 'انت اللي تبدأ' : 'صاحب الغرفة اللي يبدأ')
        : 'اللاعب الأول يبدأ';
      var items = g === 'mem'
        ? ['٢٤ كارت مقلوب', 'كل دور تفتح كارتين', 'اتطابقوا؟ بتاخدهم وبتكمل. مش متطابقين؟ بيقفلوا والدور يروح لصاحبك', starter + '. اللي معاه أكتر أزواج يكسب']
        : ['اللي يجمع ٣ في صف، أفقي أو عمودي أو مايل، يكسب', starter, 'مفيش وقت، خد راحتك'];
      var nums = ['١', '٢', '٣', '٤'], html = '';
      for (var i = 0; i < items.length; i++) html += '<div class="li"><b>' + nums[i] + '</b> ' + items[i] + '</div>';
      list.innerHTML = html;
    }
    var a1 = $('#wseat1-av'), n1 = $('#wseat1-who');
    if (a1) a1.textContent = initial(state.me.name || 'انت');
    if (n1) n1.innerHTML = '<b>' + (state.me.name || 'انت') + '</b>';
    var a2 = $('#wseat2-av'), n2 = $('#wseat2-who');
    var opp = state.opp && state.opp.name ? state.opp.name : '';
    if (a2) {
      a2.textContent = opp ? initial(opp) : '؟';
      a2.classList.toggle('wait', !opp);
      a2.classList.toggle('op', !!opp);
    }
    if (n2) { if (opp) n2.innerHTML = '<b>' + opp + '</b>'; else n2.textContent = 'مستنيين صاحبك'; }
    // once the guest is in, both sit on the same screen: rules, both names, the countdown
    var joined = !!(state.opp && state.opp.name);
    var card = $('#scr-wait .codecard'), pick = $('#scr-wait .gamepick'), read = $('#wait-read');
    var head = $('#wait-h'), lead = $('#wait-lead');
    if (card) card.hidden = joined;
    if (pick) pick.hidden = joined;
    if (read) read.hidden = !joined;
    if (head) head.hidden = joined;      // screen 2 starts straight at «اقرأ القواعد»
    if (lead) lead.hidden = joined;
    var scrW = $('#scr-wait');
    if (scrW) scrW.classList.toggle('joined', joined);
    // a dead code that this player took over: say it once, until someone joins
    var fresh = $('#wait-fresh');
    if (fresh) {
      if (joined) state.freshRoom = false;
      fresh.hidden = !(state.freshRoom && !joined);
    }
    var cdBox = $('#wait-cd');
    if (cdBox) cdBox.hidden = !(cdUntil && cdLeft() > 0);
    if (g === 'mem') warmMem();                 // cards ready before the countdown ends
    var ic = $('#wgame-ic');
    if (ic) ic.innerHTML = g === 'mem' ? MEM_MINI : XO_MINI;
    var nm = $('#wgame-n');
    if (nm) nm.innerHTML = g === 'mem' ? 'الصور المتطابقة' : '<span class="xo">XO</span>';
  }
  function wireWait() {
    var copy = $('#scr-wait .share .p');
    if (copy) copy.addEventListener('click', function () { copyAndSay(state.room.code || '', copy); });
    var link = $('#scr-wait .share .g');
    if (link) link.addEventListener('click', function () {
      var base = location.href.split('?')[0].split('#')[0];
      var url = base + '?room=' + (state.room.code || '');
      if (navigator.share) {
        navigator.share({ title: 'دورك', text: 'العب معايا', url: url }).catch(function () {
          copyAndSay(url, link);                     // sharing refused: put the link on the clipboard instead
        });
        return;
      }
      copyAndSay(url, link);
    });
    var change = $('#scr-wait .gamepick a');
    if (change) change.addEventListener('click', function () {
      // changing the game must not throw the room away: same code, same room
      if (state.room.mode === 'online' && state.room.code) { syncRoomPick(); show('roompick'); return; }
      show('create');
    });
    var x = $('#scr-wait .top .x');
    if (x) x.addEventListener('click', function () { leaveRoom(true); });

  }
  function copyFallback(t) {
    try {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, t.length);
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }
  function copyText(t) {
    if (!t) return Promise.resolve(false);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(t).then(function () { return true; }, function () { return copyFallback(t); });
    }
    return Promise.resolve(copyFallback(t));
  }
  /* the button answers: «اتنسخ» when it worked, «مش قادر أنسخ» when the browser said no */
  function flashLabel(el, msg) {
    if (!el) return;
    if (!el.dataset.orig) el.dataset.orig = el.innerHTML;
    el.innerHTML = msg;
    if (el.__flashT) clearTimeout(el.__flashT);
    el.__flashT = setTimeout(function () {
      el.innerHTML = el.dataset.orig;
      delete el.dataset.orig;
      el.__flashT = null;
    }, 1700);
  }
  function copyBox(t) {
    var box = $('#copybox');
    if (!box) return;
    var input = $('.val', box);
    if (input) { input.value = t; }
    box.hidden = false;
    setTimeout(function () { if (input) { input.focus(); input.select(); } }, 60);
  }
  function copyAndSay(t, el) {
    return copyText(t).then(function (ok) {
      if (ok) { flashLabel(el, 'اتنسخ'); return true; }
      flashLabel(el, 'انسخه بنفسك');
      copyBox(t);                       // the browser refused: hand the text over instead of failing silently
      return false;
    });
  }

  /* ---------- join ---------- */
  var XO_HERO = '<svg viewBox="0 0 28 28" fill="none" stroke-linecap="round"><path d="M4 6l8 8M12 6l-8 8" stroke="#57487F" stroke-width="3"/><circle cx="19.5" cy="19.5" r="5" stroke="#1B2430" stroke-width="2.6"/></svg>';
  var MEM_HERO = '<svg viewBox="0 0 28 28" fill="none" stroke="#1B2430" stroke-width="2.3" stroke-linejoin="round"><rect x="2.5" y="6" width="13" height="18" rx="2.5"/><rect x="10" y="3" width="13" height="18" rx="2.5" fill="#FBFCFC"/><path d="M16.5 8.5l1.3 2.6 2.9.4-2.1 2 .5 2.9-2.6-1.4-2.6 1.4.5-2.9-2.1-2 2.9-.4z" fill="#57487F" stroke="#57487F" stroke-width="1.2"/></svg>';
  /* the join screen must show the game the room is actually set to, and keep up
     with it while the guest is still filling the form */
  function watchJoinRoom(code) {
    stopJoinWatch();
    if (!code) return;
    state.joinWatch = Net.subscribe(code, function (room) {
      if (!state.room || state.room.code !== code) return;   // left the join screen meanwhile
      if (!room) return;                                  // closed room: the join itself will say so
      var g = room.game === 'mem' ? 'mem' : 'xo';
      if (state.joinGame !== g) {
        state.joinGame = g;
        state.game = g;
        if (state.screen === 'join') syncJoin();
      }
    }, function () {});
  }
  function stopJoinWatch() {
    if (state.joinWatch) { state.joinWatch.stop(); state.joinWatch = null; }
  }
  function paintJoinGame() {
    var known = state.joinGame === 'mem' || state.joinGame === 'xo';
    var g = state.joinGame === 'mem' ? 'mem' : 'xo';
    var scr = $('#scr-join');
    if (scr) scr.classList.toggle('pending', !known);
    var hero = $('#join-hero');
    if (hero) hero.innerHTML = g === 'mem' ? MEM_HERO : XO_HERO;
    var title = $('#join-title');
    if (title) title.innerHTML = g === 'mem' ? 'الصور المتطابقة' : '<span class="xo">XO</span>';
    var sub = $('#join-sub');
    if (sub) sub.textContent = g === 'mem'
      ? '٢٤ كارت مقلوب. كل دور تفتح كارتين، لو اتطابقوا بتاخدهم وبتكمل، ولو لأ بيقفلوا والدور يروح لصاحبك. اللي معاه أكتر أزواج يكسب.'
      : 'الطاولة ٣ في ٣. كل واحد بيحط علامته، واحد إكس والتاني أو، بالتبادل. اللي يجمع ٣ في صف أفقي أو عمودي أو مايل الأول يكسب.';
    var meta = $('#join-meta');
    if (meta) meta.innerHTML = g === 'mem'
      ? '<span><i></i> لاعبين اتنين</span><span class="b"><i></i> ١٢ زوج</span>'
      : '<span><i></i> لاعبين اتنين</span><span class="b"><i></i> الجولة دقيقتين</span>';
  }
  function syncJoin() {
    paintJoinGame();
    // always be watching the room while this screen is up, however we got here
    if (state.room.mode === 'online' && state.room.code && !state.joinWatch) watchJoinRoom(state.room.code);
    var chip = $('#scr-join .head .chip');
    if (chip) chip.textContent = 'كود ' + (state.room.code || '----');
    var name = $('#scr-join input.nmin');
    // the field belongs to the guest: the room's data must never type in it
    if (name && document.activeElement !== name && name.value !== (state.join.name || '')) {
      name.value = state.join.name || '';
    }
    $$('#scr-join .gopt').forEach(function (p) { p.classList.toggle('on', p.dataset.g === state.join.gender); });
    var btn = $('#scr-join .acts .primary');
    if (btn) btn.classList.toggle('off', !(state.join.name && state.join.gender));
  }
  function wireJoin() {
    var name = $('#scr-join input.nmin');
    if (name) name.addEventListener('input', function () { state.join.name = name.value.trim(); syncJoin(); });
    $$('#scr-join .gopt').forEach(function (p) {
      p.dataset.g = p.textContent.trim() === 'بنت' ? 'f' : 'm';
      p.addEventListener('click', function () { state.join.gender = p.dataset.g; syncJoin(); });
    });
    var back = $('#scr-join .head .back, #scr-join .acts .ghost-btn');
    if (back) back.addEventListener('click', function () { stopJoinWatch(); show(state.room.open ? 'wait' : 'home'); });
    var btn = $('#scr-join .acts .primary');
    if (btn) btn.addEventListener('click', function () {
      if (btn.dataset.busy) return;                                  // one tap, one request
      if (!(state.join.name && state.join.gender)) {
        joinErr(state.join.name ? 'اختار ولد أو بنت' : 'اكتب اسمك الأول');
        return;
      }
      if (state.room.mode !== 'online') { startMatch(); return; }
      btn.dataset.busy = '1';
      joinErr(null);
      busy(btn, true);
      var slow = setTimeout(function () {
        joinErr('النت بطيء، لسه بنحاول');
      }, 3500);
      var hard = setTimeout(function () { end('الكود غلط أو الغرفة اتقفلت'); }, 6000);
      function end(msg) {
        clearTimeout(slow); clearTimeout(hard);
        delete btn.dataset.busy;
        busy(btn, false);
        if (msg) joinErr(msg);
      }
      joinRoom().then(function () { end(null); }, function (e) { end(joinErrText(e)); });
    });
  }

  /* ---------- play ---------- */
  function startLocal(first, second, g1, g2) {
    state.room = { code: null, open: false, mode: 'local', role: 'host', sub: null, data: null };
    state.seat = 0;
    state.me = { name: first || 'اللاعب الأول', gender: g1 || 'm' };
    state.opp = { name: second || 'اللاعب التاني', gender: g2 || 'm' };
    localNames = [first || '', second || ''];
    localG = [g1 || 'm', g2 || 'm'];
    state.score = [0, 0];
    state.roundDone = false;
    state.reactSeeded = false;
    state.starter = 0;
    state.nextStarter = null;
    startMatch();
  }
  var localG = [null, null];
  function startLocalMem(first, second, g1, g2) {
    state.room = { code: null, open: false, mode: 'local', role: 'host', sub: null, data: null };
    state.seat = 0;
    state.me = { name: first || 'اللاعب الأول', gender: g1 || 'm' };
    state.opp = { name: second || 'اللاعب التاني', gender: g2 || 'm' };
    localNames = [first || '', second || ''];
    localG = [g1 || 'm', g2 || 'm'];
    state.memDealing = false;
    memStart(0);
  }
  var localNames = ['', ''];
  function paintLocalG() {
    ['g1', 'g2'].forEach(function (cls, i) {
      $$('#scr-local .' + cls + ' .gopt').forEach(function (p) {
        p.classList.toggle('on', p.dataset.g === localG[i]);
      });
    });
    $$('#scr-local .list .row').forEach(function (r) { r.classList.toggle('on', r.dataset.game === state.game); });
    var title = $('#ltitle');
    if (title) title.textContent = state.game ? gameName(state.game) : 'لعبة اتنين';
    var go = $('#local-go');
    if (go) {
      var ok = state.game && localG[0] && localG[1] &&
               ($('#scr-local .nm1') || {}).value && ($('#scr-local .nm2') || {}).value;
      go.classList.toggle('off', !ok);
    }
  }
  function syncLocalForm() {
    var n1 = $('#scr-local .nm1'), n2 = $('#scr-local .nm2');
    if (n1) n1.value = localNames[0] || '';
    if (n2) n2.value = localNames[1] || '';
    paintLocalG();
  }
  function wireLocal() {
    var n1 = $('#scr-local .nm1'), n2 = $('#scr-local .nm2'), go = $('#local-go');
    [['g1', 0], ['g2', 1]].forEach(function (pair) {
      $$('#scr-local .' + pair[0] + ' .gopt').forEach(function (p) {
        p.addEventListener('click', function () { localG[pair[1]] = p.dataset.g; paintLocalG(); });
      });
    });
    $$('#scr-local .list .row').forEach(function (r) {
      r.addEventListener('click', function () { state.game = r.dataset.game; paintLocalG(); });
    });
    [n1, n2].forEach(function (el) { if (el) el.addEventListener('input', paintLocalG); });
    paintLocalG();
    function start() {
      var a = (n1 && n1.value || '').trim(), b = (n2 && n2.value || '').trim();
      if (!(a && b && localG[0] && localG[1] && state.game)) return;
      if (state.game === 'mem') startLocalMem(a, b, localG[0], localG[1]);
      else startLocal(a, b, localG[0], localG[1]);
    }
    if (go) go.addEventListener('click', start);
    [n1, n2].forEach(function (el) {
      if (!el) return;
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); start(); } });
    });
    var back = $('#scr-local .back');
    if (back) back.addEventListener('click', function () { show('home'); });
  }
  function startMatch() {
    var first = state.nextStarter === 1 ? 1 : 0;
    state.starter = first;
    state.nextStarter = null;
    state.match = XO.newMatch();
    state.match.turn = first;
    state.endToken = (state.endToken || 0) + 1;
    state.roundDone = false;
    state.optScore = false;
    show('play');
  }
  var boardKey = '';
  function setText(el, v) { if (el && el.textContent !== String(v)) el.textContent = v; }
  function renderBoard() {
    syncPhrase();
    var m = state.match; if (!m) return;
    var mine = (m.turn === state.seat);
    var key = m.cells.join('') + '|' + state.score.join('') + '|' + (mine ? 1 : 0) + '|' +
              state.opp.name + '|' + (m.line ? m.line.join('') : '') + '|' +
              (state.room.mode === 'local' ? 'L' + state.me.name : 'O');
    if (key === boardKey) return;             // nothing changed: touch nothing
    boardKey = key;
    var cells = $$('#scr-play .board .cell');
    cells.forEach(function (c, i) {
      var v = m.cells[i];
      var want = v === 0 ? 'x' : (v === 1 ? 'o' : '');
      if (c.dataset.v === want) return;       // this cell already shows the right mark
      c.dataset.v = want;
      c.innerHTML = v === 0 ? XSVG : (v === 1 ? OSVG : '');
      c.classList.toggle('taken', v !== null);
    });
    var pls = $$('#scr-play .pbar .pl');
    var localMode = state.room.mode === 'local';
    if (pls[0]) {
      if (state.me.name) setText($('.av', pls[0]), initial(state.me.name));
      setText($('.nm', pls[0]), localMode ? (state.me.name || 'اللاعب الأول') : 'انت');
      setText($('.sc', pls[0]), state.score[0]);
      pls[0].classList.toggle('on', mine);
    }
    if (pls[1]) {
      setText($('.nm', pls[1]), state.opp.name);
      setText($('.av', pls[1]), initial(state.opp.name));
      setText($('.sc', pls[1]), state.score[1]);
      pls[1].classList.toggle('on', !mine);
    }
    var turn = $('#scr-play .turn');
    if (turn) {
      var txt = localMode ? ('دور ' + (m.turn === 0 ? (state.me.name || 'اللاعب الأول') : state.opp.name))
                          : (mine ? 'دورك' : 'دور ' + state.opp.name);
      if (m.over) {                       // the round is decided: say it here too
        if (m.winner == null) {
          txt = 'تعادل';
        } else if (!localMode && m.winner === state.seat) {
          txt = state.me.gender === 'f' ? 'كسبتي' : 'كسبت';
        } else {                          // a name on the table: it takes the winner's gender
          var wName = localMode ? (m.winner === 0 ? (state.me.name || 'اللاعب الأول') : state.opp.name)
                                : (state.opp.name || 'اللاعب التاني');
          var wGen = localMode ? (m.winner === 0 ? state.me.gender : state.opp.gender) : state.opp.gender;
          txt = wName + (wGen === 'f' ? ' كسبت' : ' كسب');
        }
      }
      if (turn.dataset.t !== txt) { turn.dataset.t = txt; turn.innerHTML = '<i></i> ' + txt; }
    }
  }
  function wirePlay() {
    var board = $('#scr-play .board');
    if (!board) return;
    // capture the approved marks, then start empty
    $$('.cell', board).forEach(function (c) {
      var html = c.innerHTML;
      if (!html) return;
      if (/circle/.test(html)) { if (!OSVG) OSVG = html; }
      else if (/path/.test(html)) { if (!XSVG) XSVG = html; }
      c.innerHTML = '';
    });
    board.addEventListener('click', function (e) {
      var cell = e.target.closest('.cell'); if (!cell) return;
      var i = $$('.cell', board).indexOf(cell);
      if (state.room.mode === 'online') { onlineMove(i); return; }
      var res = XO.play(state.match, i);
      if (!res) return;
      renderBoard();
      if (res.type === 'win') settleEnd({ player: res.player, line: res.line });
      else if (res.type === 'draw') settleEnd(null);
    });
    var x = $('#scr-play .xbtn');
    if (x) x.addEventListener('click', function () { leaveAsk(); });

    // reaction row: reuse the approved markup, wire it up
    wireReact($('#scr-play .rrow'));
    var scr = $('#scr-play .screen');
    if (scr && !$('#scr-play .bub')) {
      var bub = document.createElement('div'); bub.className = 'bub'; bub.id = 'bub';
      scr.appendChild(bub);
    }
  }
  function wireReact(row) {
    if (!row || row.dataset.wired === '1') return;
    row.dataset.wired = '1';
    {
      var EMS = ['\ud83d\udc4f','\ud83d\ude02','\ud83d\ude2d','\ud83d\udd25','\ud83e\udd14','\ud83e\udd73','\ud83d\ude0e','\ud83e\udd21'];
      var rbs = $$('.rb', row);
      EMS.forEach(function (em, i) {
        var b = rbs[i]; if (!b) return;
        b.textContent = em;
        b.addEventListener('click', function () { sendReact(em, false); });
      });
      var rps = $$('.rp', row);
      if (rps[0]) { rps[0].textContent = phrase(); rps[0].addEventListener('click', function () { sendReact(rps[0].textContent, true); }); }
      if (rps[1]) { rps[1].textContent = '\u062d\u0638\u0643 \u062d\u0644\u0648'; rps[1].addEventListener('click', function () { sendReact('\u062d\u0638\u0643 \u062d\u0644\u0648', true); }); }
    }
  }
  function phrase() {
    var g = state.opp.gender;
    return g === 'f' ? 'يا بنت اللعيبة' : 'يا ابن اللعيبة';
  }
  /* the phrase follows the opponent, whose gender arrives with the room */
  function syncPhrase() {
    ['#scr-play', '#scr-mem'].forEach(function (root) {
      var rps = $$(root + ' .rrow .rp');
      if (!rps[0]) return;
      var t = phrase();
      if (rps[0].textContent !== t) rps[0].textContent = t;
    });
  }
  var bubbleTimer = null, fadeTimer = null;
  var lastReact = null;
  var bubTopCache = null;
  function activeRoot() { return state.screen === 'mem' ? '#scr-mem' : '#scr-play'; }
  function bubbleTop() {
    if (bubTopCache !== null) return bubTopCache;      // measured once per screen size
    var r = activeRoot();
    var scr = $(r + ' .screen'), board = $(r + ' .board'), turn = $(r + ' .turnwrap');
    if (!scr || !board || !turn) return null;
    var sr = scr.getBoundingClientRect(), br = board.getBoundingClientRect(), tr = turn.getBoundingClientRect();
    var gapTop = tr.bottom - sr.top, gapBottom = br.top - sr.top;
    bubTopCache = Math.round(gapTop + Math.max(4, (gapBottom - gapTop - 40) / 2));
    return bubTopCache;
  }
  window.addEventListener('resize', function () { bubTopCache = null; });
  window.addEventListener('orientationchange', function () { bubTopCache = null; });
  function sendReact(text, isPhrase) {
    bubble(text, isPhrase);                       // the one who tapped sees it at once
    if (state.room.mode !== 'online' || !state.room.code) return;
    var id = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    lastReact = id;                               // so the snapshot does not replay it
    Net.react(state.room.code, state.seat === 0 ? 'X' : 'O', text, isPhrase, id)
      .catch(function () {                        // offline: say so instead of hanging
        var b = $(activeRoot() + ' .bub');
        if (b) { clearTimeout(bubbleTimer); clearTimeout(fadeTimer); b.className = 'bub'; }
        playNote('التفاعل مش وصل');
      });
  }
  var noteTimer = null;
  function playNote(msg) {
    var n = $('#scr-play .rnote');
    if (!n) {
      n = document.createElement('div');
      n.className = 'rnote';
      var row = $('#scr-play .rrow');
      if (row && row.parentNode) row.parentNode.insertBefore(n, row.nextSibling);
      else return;
    }
    n.textContent = msg;
    n.classList.add('on');
    clearTimeout(noteTimer);
    noteTimer = setTimeout(function () { n.classList.remove('on'); }, 2200);
  }
  function bubble(text, isPhrase) {
    var b = $(activeRoot() + ' .bub'); if (!b) return;
    // one span holding the whole line: the words can never be spread apart
    b.textContent = '';
    var tx = document.createElement('span');
    tx.className = 'tx';
    tx.textContent = text;
    b.appendChild(tx);
    b.className = 'bub on' + (isPhrase ? ' ph' : '');
    // centered in the empty space between the turn chip and the board
    var t = bubbleTop();
    if (t !== null) b.style.top = t + 'px';
    b.style.left = '50%';
    b.style.right = 'auto';
    b.style.transform = 'translateX(-50%)';
    clearTimeout(bubbleTimer); clearTimeout(fadeTimer);
    b.style.opacity = '1';
    bubbleTimer = setTimeout(function () {
      b.style.opacity = '0';                          // 1.6s up, then a soft 200ms fade
      fadeTimer = setTimeout(function () { b.className = 'bub'; b.style.opacity = ''; }, 200);
    }, 1600);
  }

  /* ---------- end of match ---------- */
  function fmt(ms) {
    var s = Math.max(1, Math.round(ms / 1000));
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }
  function showEnd() {
    var m = state.match;
    var won = m.winner === state.seat;
    var win = $('#scr-end .win');
    var localMode = state.room.mode === 'local';
    if (m.winner === null) {
      win.textContent = 'تعادل';
    } else if (localMode) {
      var wg = m.winner === 0 ? state.me.gender : state.opp.gender;
      win.textContent = (m.winner === 0 ? (state.me.name || 'اللاعب الأول') : (state.opp.name || 'اللاعب التاني')) +
                        (wg === 'f' ? ' كسبت' : ' كسب');
    } else {
      var fem = state.opp.gender === 'f';
      var mineF = state.me.gender === 'f';
      win.textContent = won ? (mineF ? 'كسبتي' : 'كسبت')
                            : (state.opp.name || 'اللاعب التاني') + (fem ? ' كسبت' : ' كسب');
    }
    var nums = $$('#scr-end .score .num');
    if (nums[0]) nums[0].textContent = state.score[0];
    if (nums[1]) nums[1].textContent = state.score[1];
    var ns = $$('#scr-end .score .n');
    if (ns[0]) ns[0].textContent = localMode ? (state.me.name || 'اللاعب الأول') : 'أنت';
    if (ns[1]) ns[1].textContent = state.opp.name;
    var avs = $$('#scr-end .score .av');
    if (avs[0] && state.me.name) avs[0].textContent = initial(state.me.name);
    if (avs[1]) avs[1].textContent = initial(state.opp.name);
    var mcs = $$('#scr-end .miniboard .mc');
    mcs.forEach(function (c, i) {
      var v = m.cells[i];
      c.innerHTML = v === 0 ? XSVG : (v === 1 ? OSVG : '');
      c.classList.toggle('w', !!(m.line && m.line.indexOf(i) >= 0));
    });
    show('end');
  }
  /* ---------- «لعبة تانية» inside a room: same code, host picks, both get the countdown ---------- */
  function syncRoomPick() {
    var scr = $('#scr-roompick');
    if (!scr) return;
    var host = state.room.mode === 'online' && state.seat === 0;
    scr.classList.toggle('guest', !host);
    var lead = $('#rp-lead');
    if (lead) lead.textContent = host ? 'اختار اللعبة الجديدة.' : 'صاحب الغرفة بيختار اللعبة الجديدة.';
    var w = $('#rp-wait');
    if (w) w.hidden = host;
    var a1 = $('#rp-av1'), n1 = $('#rp-n1'), a2 = $('#rp-av2'), n2 = $('#rp-n2');
    if (a1) a1.textContent = initial(state.me.name || 'انت');
    if (n1) n1.textContent = state.me.name || 'انت';
    var opp = state.opp && state.opp.name ? state.opp.name : '';
    if (a2) a2.textContent = opp ? initial(opp) : '؟';
    if (n2) n2.textContent = opp;
    var err = $('#rp-err');
    if (err) err.hidden = true;
  }
  function wireRoomPick() {
    $$('#scr-roompick .row').forEach(function (r) {
      r.addEventListener('click', function () {
        if (state.room.mode !== 'online' || state.seat !== 0) return;
        pickRoomGame(r.dataset.game);
      });
    });
    var x = $('#scr-roompick .top .x');
    if (x) x.addEventListener('click', function () { leaveAsk(); });
  }
  function pickRoomGame(g) {
    if (!g || state.pickBusy) return;
    var err = $('#rp-err');
    if (err) err.hidden = true;
    state.pickBusy = true;
    var code = state.room.code, prev = state.game;
    var alone = !(state.room.data && state.room.data.guest);
    if (alone) {
      // nobody has joined yet: just change the room's game, no countdown to start
      Net.setGame(code, g).then(function () {
        state.pickBusy = false;
        if (state.screen !== 'wait') show('wait'); else syncWait();
      }, function (e) {
        state.pickBusy = false;
        if (window.console) console.warn('game change refused', e && (e.status || e.message));
        if (err) err.hidden = false;
      });
      return;
    }
    var chain = Promise.resolve();
    if (prev === 'xo') chain = Net.rematch(code, 0).catch(function () {});
    chain.then(function () {
      return Net.startNewGame(code, g, Net.nowMs() + CD_MS);   // game + start time land together
    }).then(function () {
      state.pickBusy = false;
    }, function (e) {
      state.pickBusy = false;
      if (window.console) console.warn('new game refused', e && (e.status || e.message));
      if (err) err.hidden = false;
    });
  }
  /* «لعبة تانية» in same-device mode: back to «مين بيلعب؟» with the same two players, no game chosen */
  function backToLocalPicker() {
    state.room = { code: null, open: false, mode: 'local', role: 'host', sub: null, data: null };
    localNames = [state.me.name || localNames[0] || '', state.opp.name || localNames[1] || ''];
    localG = [state.me.gender || localG[0] || 'm', state.opp.gender || localG[1] || 'm'];
    state.game = null;                 // nothing picked yet: «ابدأ» stays off until a game is chosen
    state.match = null;
    state.mem = null;
    state.score = [0, 0];
    state.roundDone = false;
    state.nextStarter = null;
    show('local');
  }
  function wireEnd() {
    var again = $('#scr-end .acts .primary');
    if (again) again.addEventListener('click', function () {
      if (state.room.mode === 'online') {
        if (again.dataset.busy) return;
        again.dataset.busy = '1';
        var mm = state.match;
        var nextStart = (mm && mm.winner != null) ? (mm.winner === 0 ? 0 : 1) : (state.starter === 1 ? 0 : 1);
        Net.rematch(state.room.code, nextStart).then(function () {
          delete again.dataset.busy;
        }, function (e) {
          delete again.dataset.busy;
          if (window.console) console.warn('rematch refused', e && (e.status || e.message));
          Net.get(state.room.code).then(function (room) { if (room) applyRoom(room); }).catch(function () {});
        });
        return;
      }
      startMatch();
    });
    var other = $('#scr-end .acts .ghost-btn');
    if (other) other.addEventListener('click', function () {
      if (state.room.mode === 'online') {
        syncRoomPick(); show('roompick');
        Net.setPick(state.room.code, true).catch(function () {});
        return;
      }
      backToLocalPicker();
    });
    var x = $('#scr-end .xabs');
    if (x) x.addEventListener('click', function () { leaveAsk(); });
  }

  /* ---------- matching pairs: screens ---------- */
  function wireMem() {
    var x = $('#scr-mem .xbtn');
    if (x) x.addEventListener('click', function () { leaveAsk(); });
  }
  function wireMemEnd() {
    var again = $('#scr-memend .acts .primary');
    if (again) again.addEventListener('click', function () {
      if (again.dataset.busy) return;
      again.dataset.busy = '1';
      memRematch();
      setTimeout(function () { delete again.dataset.busy; }, 900);
    });
    var other = $('#scr-memend .acts .ghost-btn');
    if (other) other.addEventListener('click', function () {
      if (state.room.mode === 'online') {
        syncRoomPick(); show('roompick');
        Net.setPick(state.room.code, true).catch(function () {});
        return;
      }
      backToLocalPicker();
    });
    var x = $('#scr-memend .xabs');
    if (x) x.addEventListener('click', function () { leaveAsk(); });
  }

  /* ---------- closed ---------- */
  function wireCopyBox() {
    var box = $('#copybox');
    if (!box) return;
    var ok = $('.ok', box);
    if (ok) ok.addEventListener('click', function () { box.hidden = true; });
    box.addEventListener('click', function (e) { if (e.target === box) box.hidden = true; });
  }
  function wireClosed() {
    var b = $('#scr-closed .primary, #scr-closed .ghost-btn');
    if (b) b.addEventListener('click', function () { show('home'); });
  }


  /* ---------- matching pairs ---------- */
  var MEM_REVEAL = 900;
  var memTimer = null, memAnimated = '';

  function gameName(g) { return g === 'mem' ? 'الصور المتطابقة' : 'XO'; }

  function memPairNo(k) { var n = +k; return (n >= 1 && n <= MEM.pairs) ? n : 0; }
  /* Firebase hands an object with numeric keys 1..12 back as an array with a hole at 0,
     so only real pair numbers 1..12 ever count */
  function memGotFrom(node) {
    var got = {};
    if (!node) return got;
    var keys = Array.isArray(node) ? node.map(function (_, i) { return String(i); }) : Object.keys(node);
    keys.forEach(function (k) {
      var n = memPairNo(k);
      if (!n) return;
      var v = node[k];
      if (v === 'X' || v === 'O') got[n] = v === 'X' ? 0 : 1;
    });
    return got;
  }
  function memCollected(m) {
    if (!m || !m.got) return 0;
    var n = 0;
    Object.keys(m.got).forEach(function (k) { if (memPairNo(k)) n++; });
    return n;
  }
  function memScores() {
    var m = state.mem, s = [0, 0];
    if (!m) return s;
    Object.keys(m.got).forEach(function (k) { if (!memPairNo(k)) return; var w = m.got[k]; if (w === 0 || w === 1) s[w]++; });
    return s;
  }
  /* the 24 cards and their icons cost a first-paint on a cold browser: draw them
     once as soon as the game is known, so nobody starts the round late */
  var memWarmed = false;
  function warmMem() {
    if (memWarmed) return;
    memWarmed = true;
    try {
      memBuild();
      if (typeof MEM === 'undefined' || !MEM.icons) return;
      var box = document.createElement('div');
      box.setAttribute('aria-hidden', 'true');
      box.style.cssText = 'position:absolute;left:-9999px;top:0;width:2px;height:2px;overflow:hidden;opacity:0;pointer-events:none';
      var html = '';
      for (var i = 1; i <= MEM.pairs; i++) {
        html += '<div class="pc"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + MEM.icons[i] + '</svg></div>';
      }
      box.innerHTML = html;
      document.body.appendChild(box);
      void box.offsetHeight;                      // force the layout and paint now, not at the first tap
      setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 5000);
    } catch (e) {}
  }
  function memBuild() {
    var b = $('#scr-mem .board');
    if (!b || b.dataset.built === '1') return;
    b.dataset.built = '1';
    var html = '';
    for (var i = 0; i < 24; i++) html += '<div class="card" data-i="' + i + '"><span class="q">؟</span><span class="slot"></span></div>';
    b.innerHTML = html;
    b.addEventListener('click', function (e) {
      var c = e.target && e.target.closest ? e.target.closest('.card') : null;
      if (!c) return;
      memTap(+c.dataset.i);
    });
  }
  function memRender() {
    var m = state.mem;
    if (!m) return;
    var cards = $$('#scr-mem .board .card');
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i], pair = m.deck[i];
      var pv = m.preview;
      var matched = m.got[pair] !== undefined || !!(pv && (i === pv[0] || i === pv[1]));
      var isOpen = m.open.indexOf(i) >= 0 && !matched;
      var slot = $('.slot', c);
      var want = (isOpen || matched) ? pair : 0;
      if (slot.dataset.p !== String(want)) {
        slot.dataset.p = String(want);
        slot.innerHTML = want ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + MEM.icons[want] + '</svg>' : '';
      }
      c.classList.toggle('open', isOpen && !matched);
      c.classList.toggle('matched', matched);
    }
    var localMode = state.room.mode === 'local';
    var sc = memScores();
    var mine = sc[state.seat] || 0, theirs = sc[1 - state.seat] || 0;
    var pls = $$('#scr-mem .pbar .pl');
    if (pls[0]) {
      setText($('.nm', pls[0]), localMode ? (state.me.name || 'اللاعب الأول') : 'انت');
      setText($('.av', pls[0]), initial(state.me.name));
      setText($('.sc', pls[0]), mine);
      pls[0].classList.toggle('on', m.turn === state.seat);
    }
    if (pls[1]) {
      setText($('.nm', pls[1]), state.opp.name || (localMode ? 'اللاعب التاني' : ''));
      setText($('.av', pls[1]), initial(state.opp.name));
      setText($('.sc', pls[1]), theirs);
      pls[1].classList.toggle('on', m.turn !== state.seat);
    }
    var turn = $('#scr-mem .turn');
    if (turn) {
      var txt;
      if (localMode) txt = 'دور ' + (m.turn === 0 ? (state.me.name || 'اللاعب الأول') : (state.opp.name || 'اللاعب التاني'));
      else if (m.turn === state.seat) txt = m.justMatched ? 'دورك تاني' : 'دورك';
      else txt = 'دور ' + (state.opp.name || 'اللاعب التاني');
      if (turn.dataset.t !== txt) { turn.dataset.t = txt; turn.innerHTML = '<i></i> ' + txt; }
    }
  }
  function memMsg(kind, last) {
    var box = $('#scr-mem .msg');
    if (!box) return;
    var b = $('b', box), i = $('i', box);
    if (!kind) { box.classList.remove('on'); return; }
    if (kind === 'match') {
      b.textContent = 'براڤو متطابقين';
      i.textContent = last ? '' : 'كمل';
      i.style.display = last ? 'none' : '';     // the last pair opens the win screen, no «كمل»
    } else {
      b.textContent = 'مش متطابقين'; i.textContent = ''; i.style.display = 'none';
    }
    box.classList.add('on');
  }
  function memTap(i) {
    var m = state.mem;
    if (!m || m.done || m.busy || state.memDone) return;
    if (state.room.mode !== 'local' && m.turn !== state.seat) return;   // online: only on your turn
    if (m.open.indexOf(i) >= 0) return;                       // already face up
    if (m.got[m.deck[i]] !== undefined) return;               // already collected
    if (m.open.length >= 2) return;
    m.open.push(i);
    m.justMatched = false;
    memRender();
    if (state.room.mode === 'online') memPush();
    if (m.open.length === 2) memReveal(false);
  }
  function memReveal(remote) {
    var m = state.mem;
    if (!m || m.open.length < 2) return;
    var a = m.open[0], b = m.open[1];
    var ok = m.deck[a] === m.deck[b];
    m.busy = true;
    m.preview = ok ? [a, b] : null;      // a pair turns dark as it lands, not after
    /* the score lands with the pair, same moment as the pulse, not after «كمل»;
       the pair is also held locally, so a snapshot that is still in flight (or an
       echo of this very tap, which does not carry it yet) cannot paint it back to
       cream while the round trip finishes */
    if (ok && m.got[m.deck[a]] === undefined) {
      m.got[m.deck[a]] = m.turn;
      state.memGot = state.memGot || {};
      state.memGot[m.deck[a]] = m.turn;
    }
    memAnimated = a + ',' + b;
    memRender();
    var cards = $$('#scr-mem .board .card');
    [a, b].forEach(function (i) {
      var c = cards[i];
      if (!c) return;
      c.classList.remove('pulse', 'shake');
      void c.offsetWidth;
      c.classList.add(ok ? 'pulse' : 'shake');
    });
    memMsg(ok ? 'match' : 'miss', ok && memCollected(m) >= MEM.pairs);
    if (remote) return;                                       // the room's next snapshot closes them
    if (ok && state.room.mode === 'online') memPush();         // the other side gets the pair now, not after «كمل»
    clearTimeout(memTimer);
    memTimer = setTimeout(function () { memResolve(ok, a, b); }, MEM_REVEAL);
  }
  function memResolve(ok, a, b) {
    var m = state.mem;
    if (!m) return;
    var pair = m.deck[a];
    m.open = [];
    m.busy = false;
    m.preview = null;
    if (ok) { m.got[pair] = m.turn; m.justMatched = true; }
    else { m.turn = 1 - m.turn; m.justMatched = false; }
    m.seq = (m.seq || 0) + 1;
    memRender();
    memMsg(null);
    if (state.room.mode === 'online') memPush();
    if (memCollected(m) >= MEM.pairs) setTimeout(memFinish, 520);
  }
  /* deal the cards and tell the room, without showing the board: the deck has to
     exist on BOTH devices before the shared start moment, or the guest can only
     open its board when the deck reaches it, one round trip after the host */
  function memDeal(starter) {
    state.memStarter = starter === 1 ? 1 : 0;
    state.mem = { deck: MEM.deck(), open: [], got: {}, turn: state.memStarter, seq: 0, busy: false, justMatched: false };
    state.memDone = false;
    state.memRevealing = false;
    state.memGot = {};
    memAnimated = '';
    clearTimeout(memTimer);
    memMsg(null);
    if (state.room.mode === 'online') memPush(true);           // a new round replaces the node: got starts empty
  }
  function memStart(starter) {
    memDeal(starter);
    show('mem');
  }
  function memPush(replace) {
    var m = state.mem;
    if (!m || !state.room.code) return;
    var got = {};
    Object.keys(m.got).forEach(function (k) { if (!memPairNo(k)) return; got[k] = m.got[k] === 0 ? 'X' : 'O'; });
    var send = replace ? Net.memReset : Net.memSet;
    send(state.room.code, {
      deck: m.deck.join(','),
      open: m.open.join(','),
      turn: m.turn === 0 ? 'X' : 'O',
      seq: m.seq || 0,
      got: got
    }).catch(function () {});
  }
  function memFinish() {
    if (state.memDone) return;
    state.memDone = true;
    memShowEnd();
  }
  function memShowEnd() {
    var m = state.mem;
    if (!m) return;
    var sc = memScores();
    var localMode = state.room.mode === 'local';
    var mine = sc[state.seat] || 0, theirs = sc[1 - state.seat] || 0;
    var myName = localMode ? (state.me.name || 'اللاعب الأول') : '';
    var opName = state.opp.name || 'اللاعب التاني';
    var win = $('#scr-memend .win');
    if (mine === theirs) win.textContent = 'تعادل';
    else if (localMode) {
      var won = mine > theirs ? 0 : 1;
      var nm = won === 0 ? myName : opName;
      var g = won === 0 ? state.me.gender : state.opp.gender;
      win.textContent = nm + (g === 'f' ? ' كسبت' : ' كسب');
    } else if (mine > theirs) {
      win.textContent = state.me.gender === 'f' ? 'كسبتي' : 'كسبت';
    } else {
      win.textContent = opName + (state.opp.gender === 'f' ? ' كسبت' : ' كسب');
    }
    var nums = $$('#scr-memend .num');
    if (nums[0]) nums[0].textContent = mine;
    if (nums[1]) nums[1].textContent = theirs;
    var ns = $$('#scr-memend .s .n');
    if (ns[0]) ns[0].textContent = localMode ? myName : 'أنت';
    if (ns[1]) ns[1].textContent = opName;
    var avs = $$('#scr-memend .s .av');
    if (avs[0]) avs[0].textContent = initial(state.me.name);
    if (avs[1]) avs[1].textContent = initial(state.opp.name);
    var pairs = $('#scr-memend .pairs');
    if (pairs && pairs.dataset.built !== '1') {
      pairs.dataset.built = '1';
      var html = '';
      for (var i = 1; i <= MEM.pairs; i++) {
        html += '<div class="pc"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + MEM.icons[i] + '</svg></div>';
      }
      pairs.innerHTML = html;
    }
    show('memend');
  }
  function memRematch() {
    var sc = memScores();
    var next = sc[0] === sc[1] ? 1 - (state.memStarter || 0) : (sc[0] > sc[1] ? 0 : 1);
    memStart(next);
  }
  function applyMemRoom(room) {
    var mm = room.mem;
    if (!mm || !mm.deck) {
      /* the deck may still be on its way back from our own write: if this device
         already holds it, the board opens now rather than one round trip later */
      if (state.mem && state.mem.deck) { if (state.screen !== 'mem') show('mem'); return; }
      if (state.seat === 0 && !state.memDealing) { state.memDealing = true; memStart(0); }
      else if (state.screen !== 'wait') { show('wait'); }
      return;
    }
    var deck = String(mm.deck).split(',').map(Number);
    var open = mm.open ? String(mm.open).split(',').filter(function (x) { return x !== ''; }).map(Number) : [];
    var got = {};
    got = memGotFrom(mm.got);
    /* a pair, once it has been seen on this device, never un-matches again inside
       the round: snapshots can arrive out of order (an echo of the write that did
       not carry the pair yet, landing after the one that did), and a board must
       never lose a pair it already showed */
    var held = state.memGot || {};
    Object.keys(got).forEach(function (k) { held[k] = got[k]; });
    got = held;
    state.memGot = held;
    var turn = mm.turn === 'O' ? 1 : 0;
    var seq = mm.seq || 0;
    if (seq > 0 && seq < (state.memSeqSeen || 0)) return;   // an older snapshot: it would undo what we already have
    if (seq === 0) state.memSeqSeen = 0;
    state.memSeqSeen = seq;
    var prev = state.mem;
    var again = !!(prev && prev.justMatched && turn === state.seat && prev.turn === state.seat);
    state.mem = { deck: deck, open: open, got: got, turn: turn, seq: seq, busy: false, justMatched: again };
    var fresh = seq === 0;
    if (fresh) { state.memDone = false; memAnimated = ''; state.memRevealing = false; state.memGot = {}; }
    if (fresh || (state.screen !== 'mem' && state.screen !== 'memend')) show('mem');
    if (open.length === 2) {
      var key = open[0] + ',' + open[1];
      if (memAnimated !== key) { state.memRevealing = true; memRender(); memReveal(true); }
      else memRender();
    } else {
      if (open.length === 0) { memAnimated = ''; state.memRevealing = false; memMsg(null); }
      memRender();
    }
    if (memCollected(state.mem) >= MEM.pairs && !state.memDone) memFinish();
  }

  /* ---------- asking before leaving ---------- */
  var confirmCb = null;
  function askConfirm(q, cb) {
    var el = $('#confirm');
    if (!el) { if (cb) cb(); return; }
    $('#confirm .q').textContent = q;
    confirmCb = cb;
    el.hidden = false;
  }
  function closeConfirm() { var el = $('#confirm'); if (el) el.hidden = true; confirmCb = null; }
  function wireConfirm() {
    var yes = $('#confirm .yes'), no = $('#confirm .no'), box = $('#confirm');
    if (yes) yes.addEventListener('click', function () { var cb = confirmCb; closeConfirm(); if (cb) cb(); });
    if (no) no.addEventListener('click', closeConfirm);
    if (box) box.addEventListener('click', function (e) { if (e.target === box) closeConfirm(); });
  }
  function leaveAsk() {
    if (state.room.mode === 'online') {
      askConfirm('متأكد إنك عايز تقفل الغرفة؟', function () { leaveRoom(true); });
    } else {
      askConfirm('متأكد إنك عايز تخرج؟', function () { state.room.open = false; show('home'); });
    }
  }

  /* ---------- boot ---------- */
  var PRESSABLE = '.primary,.ghost-btn,.codego,.gopt,.tile,.row,.rb,.rp,.q,.cell,.back,.xbtn,.xabs,.share .p,.share .g';
  function wirePress() {
    /* a touch should look pressed at once: :active on a phone waits for the tap
       to be recognised, so the class goes on at pointerdown and comes off on release */
    document.addEventListener('pointerdown', function (e) {
      var el = e.target && e.target.closest ? e.target.closest(PRESSABLE) : null;
      if (!el) return;
      el.classList.add('press');
      var off = function () { el.classList.remove('press'); };
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
        el.addEventListener(ev, off, { once: true });
      });
      setTimeout(off, 500);
    }, true);
  }
  function boot() {
    applyGames();
    wirePress();
    // sign in during the quiet moment after load, so the first button does not pay for it
    setTimeout(function () { try { Net.auth().catch(function () {}); } catch (e) {} }, 250);
    /* presence: a phone that comes back from the background, a network that comes
       back, a page that is going away. The heartbeat is the truth in all three. */
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') beatNow();
    });
    window.addEventListener('online', beatNow);
    window.addEventListener('pageshow', beatNow);
    window.addEventListener('pagehide', function () {
      if (!beatCode) return;
      try { Net.presenceBye(beatCode, beatSeat).catch(function () {}); } catch (e) {}
    });
    Net.primeClock();
    wireHome(); wireLocal(); wireCreate(); wireWait(); wireJoin(); wirePlay(); wireEnd(); wireClosed(); wireRoomPick(); wireCopyBox(); wireNameInputs();
    wireMem(); wireMemEnd(); wireConfirm(); wirePresence();
    var q = new URLSearchParams(location.search);
    if (q.get('room')) {
      var want = (q.get('room') || '').toUpperCase();
      var last = Net.lastRoom();
      if (last && last.code === want) { resume(); return; }   // already in this room on this device
      state.room = { code: want, open: false, mode: 'online', role: 'guest', sub: null, data: null };
      state.joinGame = null;                 // unknown until the room answers: never guess a game
      show('join');
      watchJoinRoom(want);
      return;
    }
    if (q.get('screen')) {
      if (q.get('screen') === 'wait') {
        state.me = { name: 'عبدالله', gender: 'm' };
        state.room = { code: '4B7K', open: true };
      }
      if (q.get('screen') === 'join') {
        state.me = { name: 'عبدالله', gender: 'm' };
        state.room = { code: '4B7K', open: true };
      }
      show(q.get('screen'));
      return;
    }
    if (q.get('demo')) {
      state.me = { name: 'عبدالله', gender: 'm' };
      state.opp = { name: 'محمود', gender: 'm' };
      state.room = { code: '4B7K', open: true };
      state.score = q.get('demo') === 'end' ? [1, 1] : [0, 0];
      startMatch();
      if (q.get('demo') === 'end') { state.match.startedAt = Date.now() - 161000; }
      var cells = $$('#scr-play .board .cell');
      var seq = q.get('demo') === 'end' ? [3, 0, 4, 1, 5, 2] : [4, 0, 2, 6, 3];
      seq.forEach(function (i) { cells[i].click(); });
      return;
    }
    resume();
  }
  document.addEventListener('DOMContentLoaded', boot);
})();
