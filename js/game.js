/* XO rules only. No DOM, no storage. */
(function (global) {
  var LINES = [
    [0,1,2],[3,4,5],[6,7,8],
    [0,3,6],[1,4,7],[2,5,8],
    [0,4,8],[2,4,6]
  ];

  function newMatch() {
    return {
      cells: new Array(9).fill(null),
      turn: 0,
      over: false,
      winner: null,
      line: null,
      startedAt: Date.now(),
      endedAt: null
    };
  }

  function winnerOf(cells) {
    for (var i = 0; i < LINES.length; i++) {
      var l = LINES[i];
      if (cells[l[0]] !== null && cells[l[0]] === cells[l[1]] && cells[l[1]] === cells[l[2]]) {
        return { player: cells[l[0]], line: l };
      }
    }
    return null;
  }

  function play(m, idx) {
    if (!m || m.over || idx < 0 || idx > 8 || m.cells[idx] !== null) return null;
    m.cells[idx] = m.turn;
    var w = winnerOf(m.cells);
    if (w) {
      m.over = true; m.winner = w.player; m.line = w.line; m.endedAt = Date.now();
      return { type: 'win', player: w.player, line: w.line };
    }
    var full = m.cells.every(function (c) { return c !== null; });
    if (full) {
      m.over = true; m.winner = null; m.endedAt = Date.now();
      return { type: 'draw' };
    }
    m.turn = 1 - m.turn;
    return { type: 'move' };
  }

  global.XO = { newMatch: newMatch, play: play, winnerOf: winnerOf, LINES: LINES };
})(window);
