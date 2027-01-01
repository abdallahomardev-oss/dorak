#!/usr/bin/env node
/* دورك — rules self-test.
   Run it AFTER deploying rules.json:  node tools/rules-selftest.mjs
   It signs in two throwaway anonymous users, creates a real room and checks
   that legal writes pass and illegal ones are refused by the server.

   Against the database in test mode every "deny" case passes the write, so the
   run reports failures: that is the expected result until the rules are live. */

const KEY = 'AIzaSyCR5zgGc0ZD_XfTviko3bLat5GnGFii5Mg';
const DB = 'https://dorak-fbd92-default-rtdb.europe-west1.firebasedatabase.app';

async function anon() {
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + KEY,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}' });
  const j = await r.json();
  if (!j.idToken) throw new Error('anonymous auth failed');
  return { uid: j.localId, tok: j.idToken };
}

function call(tok, method, path, body) {
  return fetch(DB + path + '.json?auth=' + encodeURIComponent(tok), {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  }).then(r => r.status);
}

let pass = 0, fail = 0;
function check(name, got, want) {
  const ok = got === want;
  ok ? pass++ : fail++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + '  (got ' + got + ', want ' + want + ')');
}

const CODE = 'T' + Math.random().toString(36).slice(2, 5).toUpperCase();
const room = '/rooms/' + CODE;

(async () => {
  const A = await anon();          // host, plays X
  const B = await anon();          // guest, plays O
  const C = await anon();          // stranger

  check('host creates the room', await call(A.tok, 'PUT', room, {
    createdAt: { '.sv': 'timestamp' },
    host: { uid: A.uid, name: 'A', gender: 'm' },
    moves: 0
  }), 200);

  check('second create of the same code refused', await call(B.tok, 'PUT', room, {
    host: { uid: B.uid, name: 'B', gender: 'm' }, moves: 0
  }), 401);

  check('guest joins', await call(B.tok, 'PUT', room + '/guest', { uid: B.uid, name: 'B', gender: 'f' }), 200);

  check('third player cannot take the guest seat', await call(C.tok, 'PUT', room + '/guest', { uid: C.uid, name: 'C', gender: 'm' }), 401);

  check('host plays X on an empty cell', await call(A.tok, 'PATCH', room, { 'board/4': 'X', moves: 1 }), 200);

  check('host cannot play twice in a row', await call(A.tok, 'PATCH', room, { 'board/0': 'X', moves: 2 }), 401);

  check('guest plays O on its turn', await call(B.tok, 'PATCH', room, { 'board/0': 'O', moves: 2 }), 200);

  check('guest cannot play twice in a row', await call(B.tok, 'PATCH', room, { 'board/1': 'O', moves: 3 }), 401);

  check('guest cannot paint an X', await call(B.tok, 'PATCH', room, { 'board/1': 'X', moves: 3 }), 401);

  check('a used cell stays used', await call(A.tok, 'PATCH', room, { 'board/4': 'X', moves: 3 }), 401);

  check('moves cannot jump', await call(A.tok, 'PATCH', room, { 'board/1': 'X', moves: 7 }), 401);

  check('stranger cannot move', await call(C.tok, 'PATCH', room, { 'board/1': 'X', moves: 3 }), 401);

  check('unknown field refused', await call(A.tok, 'PUT', room + '/winner', 'X'), 401);

  check('rematch before the round is played refused', await call(A.tok, 'PATCH', room, { board: null, moves: 0 }), 401);

  check('round record before 5 moves refused', await call(A.tok, 'PUT', room + '/rounds/0', { winner: 'X', line: [0, 1, 2] }), 401);

  // finish the round: X 4,2,6 beats O 0,8
  await call(A.tok, 'PATCH', room, { 'board/2': 'X', moves: 3 });
  await call(B.tok, 'PATCH', room, { 'board/8': 'O', moves: 4 });
  check('winning move', await call(A.tok, 'PATCH', room, { 'board/6': 'X', moves: 5 }), 200);

  check('a claimed line that is not on the board is refused',
    await call(A.tok, 'PUT', room + '/rounds/0', { winner: 'O', line: [0, 1, 2] }), 401);

  check('the real winning line is accepted',
    await call(A.tok, 'PUT', room + '/rounds/0', { winner: 'X', line: [2, 4, 6] }), 200);

  check('the same round cannot be rewritten',
    await call(B.tok, 'PUT', room + '/rounds/0', { winner: 'O', line: [0, 4, 8] }), 401);

  check('the round is marked finished', await call(A.tok, 'PATCH', room, { finished: true }), 200);

  check('rematch clears a finished round and hands the start to the guest',
    await call(A.tok, 'PATCH', room, { board: null, moves: 0, finished: null, start: 1 }), 200);

  check('the host cannot open a round the guest started',
    await call(A.tok, 'PATCH', room, { 'board/0': 'X', moves: 1 }), 401);

  check('the guest opens the round she was given', await call(B.tok, 'PATCH', room, { 'board/0': 'O', moves: 1 }), 200);

  check('the host answers with X', await call(A.tok, 'PATCH', room, { 'board/1': 'X', moves: 2 }), 200);

  check('host closes the room', await call(A.tok, 'DELETE', room), 200);

  /* ---------- matching pairs ---------- */
  const MCODE = 'M' + Math.random().toString(36).slice(2, 5).toUpperCase();
  const mroom = '/rooms/' + MCODE;
  const deck = '1,2,3,4,5,6,7,8,9,10,11,12,1,2,3,4,5,6,7,8,9,10,11,12';

  check('a pairs room is created', await call(A.tok, 'PUT', mroom, {
    createdAt: { '.sv': 'timestamp' },
    host: { uid: A.uid, name: 'A', gender: 'm' },
    game: 'mem',
    moves: 0
  }), 200);

  check('the guest joins the pairs room', await call(B.tok, 'PUT', mroom + '/guest', { uid: B.uid, name: 'B', gender: 'f' }), 200);

  check('an unknown game is refused', await call(A.tok, 'PUT', mroom + '/game', 'chess'), 401);

  check('the host deals the cards', await call(A.tok, 'PUT', mroom + '/mem', {
    deck: deck, open: '', turn: 'X', seq: 0
  }), 200);

  check('the guest cannot move out of turn', await call(B.tok, 'PUT', mroom + '/mem', {
    deck: deck, open: '3', turn: 'X', seq: 1
  }), 401);

  check('the host flips a card', await call(A.tok, 'PUT', mroom + '/mem', {
    deck: deck, open: '3', turn: 'X', seq: 1
  }), 200);

  check('the host takes a pair and keeps the turn', await call(A.tok, 'PUT', mroom + '/mem', {
    deck: deck, open: '', turn: 'X', seq: 2, got: { '4': 'X' }
  }), 200);

  check('the deck cannot change mid-round', await call(A.tok, 'PUT', mroom + '/mem', {
    deck: '12,11,10,9,8,7,6,5,4,3,2,1,12,11,10,9,8,7,6,5,4,3,2,1', open: '', turn: 'X', seq: 3
  }), 401);

  check('a pair outside 1-12 is refused', await call(A.tok, 'PUT', mroom + '/mem', {
    deck: deck, open: '', turn: 'X', seq: 3, got: { '13': 'X' }
  }), 401);

  check('the guest takes over on a miss', await call(A.tok, 'PUT', mroom + '/mem', {
    deck: deck, open: '', turn: 'O', seq: 3
  }), 200);

  check('the guest can move now', await call(B.tok, 'PUT', mroom + '/mem', {
    deck: deck, open: '9', turn: 'O', seq: 4
  }), 200);

  check('a full board cannot be re-dealt mid-round', await call(A.tok, 'PUT', mroom + '/mem', {
    deck: deck, open: '', turn: 'O', seq: 0
  }), 401);

  check('the host closes the pairs room', await call(A.tok, 'DELETE', mroom), 200);

  /* ---------- presence, a seat that was left, an abandoned room ---------- */
  const PCODE = 'P' + Math.random().toString(36).slice(2, 5).toUpperCase();
  const proom = '/rooms/' + PCODE;

  check('a room is created for the presence checks', await call(A.tok, 'PUT', proom, {
    createdAt: { '.sv': 'timestamp' },
    host: { uid: A.uid, name: 'A', gender: 'm' },
    moves: 0
  }), 200);

  check('the host beats its own presence', await call(A.tok, 'PATCH', proom, {
    'presence/host/beat': { '.sv': 'timestamp' }
  }), 200);

  check('the host cannot beat the empty guest seat', await call(A.tok, 'PATCH', proom, {
    'presence/guest/beat': { '.sv': 'timestamp' }
  }), 401);

  check('a presence field nobody knows is refused', await call(A.tok, 'PUT', proom + '/presence/host/awake', true), 401);

  check('a presence time has to be a number', await call(A.tok, 'PUT', proom + '/presence/host/beat', 'now'), 401);

  check('a stranger cannot beat the host presence', await call(C.tok, 'PATCH', proom, {
    'presence/host/beat': { '.sv': 'timestamp' }
  }), 401);

  check('the guest joins the presence room', await call(B.tok, 'PUT', proom + '/guest', { uid: B.uid, name: 'B', gender: 'f' }), 200);

  check('the guest beats its own presence', await call(B.tok, 'PATCH', proom, {
    'presence/guest/beat': { '.sv': 'timestamp' }
  }), 200);

  check('a present guest cannot be pushed out of the seat', await call(C.tok, 'PUT', proom + '/guest', {
    uid: C.uid, name: 'C', gender: 'm'
  }), 401);

  check('a guest who said goodbye keeps the seat inside the grace period',
    await call(B.tok, 'PATCH', proom, {
      'presence/guest/bye': { '.sv': 'timestamp' }
    }), 200);

  check('and still cannot be pushed out right after it', await call(C.tok, 'PUT', proom + '/guest', {
    uid: C.uid, name: 'C', gender: 'm'
  }), 401);

  check('a seat left for good can be taken', await call(B.tok, 'PUT', proom + '/presence/guest/beat', 1), 200);

  check('the seat of a player who never came back is free', await call(C.tok, 'PUT', proom + '/guest', {
    uid: C.uid, name: 'C', gender: 'm'
  }), 200);

  check('the player who took the seat beats it as its own', await call(C.tok, 'PATCH', proom, {
    'presence/guest/beat': { '.sv': 'timestamp' }
  }), 200);

  check('the host closes the presence room', await call(A.tok, 'DELETE', proom), 200);

  /* an abandoned room: the host is gone and nobody else is in it */
  const ACODE = 'A' + Math.random().toString(36).slice(2, 5).toUpperCase();
  const aroom = '/rooms/' + ACODE;
  check('an old room with a gone host is created', await call(A.tok, 'PUT', aroom, {
    createdAt: 1,
    host: { uid: A.uid, name: 'A', gender: 'm' },
    moves: 0,
    presence: { host: { beat: 1 } }
  }), 200);

  check('a room with nobody in it can be cleared by whoever finds it',
    await call(C.tok, 'DELETE', aroom), 200);

  const BCODE = 'B' + Math.random().toString(36).slice(2, 5).toUpperCase();
  const broom = '/rooms/' + BCODE;
  check('a fresh room is created', await call(A.tok, 'PUT', broom, {
    createdAt: { '.sv': 'timestamp' },
    host: { uid: A.uid, name: 'A', gender: 'm' },
    moves: 0
  }), 200);
  await call(A.tok, 'PATCH', broom, { 'presence/host/beat': { '.sv': 'timestamp' } });

  check('a room whose host is there cannot be cleared by a stranger',
    await call(C.tok, 'DELETE', broom), 401);

  check('the host closes its own room', await call(A.tok, 'DELETE', broom), 200);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('error:', e.message); process.exit(2); });
