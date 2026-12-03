/*
 * Sudoku — fill the 9×9 grid so every row, column and 3×3 box contains the numbers 1–9 exactly once.
 * Features: 3 difficulties, pencil notes, undo, hints, mistake limit, timer + pause, saved game, scoreboard, sound.
 *
 * HOW THIS FILE IS ORGANISED (top to bottom):
 *   1. settings + saved data (localStorage)    4. creating a puzzle (solver + generator)
 *   2. sound effects (Web Audio, no files)     5. game state + actions (place, erase, notes, undo, hint, win/lose)
 *   3. board geometry (rows/cols/boxes)        6. drawing the screen, timer, input (tap / keyboard), buttons
 *
 * KEY IDEA: the board is stored in flat arrays with one entry per square (index = row * 9 + col, so 0–80):
 *   given[]    – the printed numbers (0 = empty)          solution[] – the one correct finished grid
 *   vals[]     – what is on the board right now           notes[]    – pencil marks, one bit per digit (bit 0 = "1")
 * render() redraws the whole board from those arrays, so after any change we just update them and call render().
 * Everything is wrapped in (() => { ... })() so nothing leaks into the page's global scope.
 */
(() => {
  'use strict';

  /* ---------- settings ---------- */
  // Game rules you can tweak:
  const MAX_MISTAKES = 3;   // wrong numbers allowed before the game is lost
  const MAX_HINTS = 3;      // hints available per puzzle
  const HISTORY_MAX = 200;  // how many undo steps to remember
  // How many printed numbers ("clues") each difficulty keeps. Fewer clues = harder.
  const CLUES = { easy: 40, medium: 32, hard: 26 };
  const LABEL = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

  /* ---------- saved data ---------- */
  // localStorage wrapper. The try/catch keeps the game working if the browser blocks storage (e.g. private mode) —
  // the game still plays, it just won't remember anything.
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  };
  // 'prefs' = settings (difficulty, sound on/off).
  const prefs = Object.assign({ diff: 'easy', sound: true }, store.get('sudoku-prefs', {}));
  // 'data' = scoreboard: puzzles played / won, win streaks and the best (fastest) time per difficulty.
  const data = Object.assign({ played: 0, won: 0, streak: 0, bestStreak: 0, best: { easy: null, medium: null, hard: null } }, store.get('sudoku-data', {}));
  data.best = Object.assign({ easy: null, medium: null, hard: null }, data.best);
  const savePrefs = () => store.set('sudoku-prefs', prefs);
  const saveData = () => store.set('sudoku-data', data);

  // Shorthand for document.getElementById.
  const $ = id => document.getElementById(id);

  /* ---------- sound ---------- */
  // The AudioContext is created lazily because browsers only allow sound after a user gesture.
  let actx = null;
  function audio() {
    if (!prefs.sound) return null;
    try {
      if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
    } catch (e) { return null; }
    return actx;
  }
  // Plays one synthesized note: frequency (Hz), duration (s), and options (wave type, volume, delay, pitch slide to).
  function tone(freq, dur, o = {}) {
    const ac = audio(); if (!ac) return;
    const t0 = ac.currentTime + (o.delay || 0);
    const osc = ac.createOscillator(), g = ac.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (o.slide) osc.frequency.exponentialRampToValueAtTime(o.slide, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(o.vol || 0.15, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(ac.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  }
  // Named sound effects built from tone().
  const sfx = {
    select() { tone(520, .04, { vol: .06 }); },
    place() { tone(660, .08, { type: 'triangle' }); },
    note() { tone(900, .03, { vol: .06 }); },
    wrong() { tone(200, .22, { type: 'sawtooth', vol: .12, slide: 130 }); },
    erase() { tone(400, .06, { vol: .08, slide: 300 }); },
    hint() { tone(880, .1, { delay: 0 }); tone(1175, .14, { delay: .09 }); },
    done() { tone(784, .1); tone(988, .14, { delay: .08 }); },   // a digit/row has been completed
    win() { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, .2, { delay: i * .11, type: 'triangle' })); },
    lose() { [392, 330, 262, 196].forEach((f, i) => tone(f, .25, { delay: i * .16, type: 'sawtooth', vol: .1 })); }
  };
  // Unlock audio on the first tap/click (required by mobile browsers).
  document.addEventListener('pointerdown', () => audio(), { once: true });
  // Short vibration on phones that support it.
  const buzz = ms => { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { /* ignore */ } };

  /* ---------- board geometry ---------- */
  // For each square index i: its row, column and 3×3 box number (0–8).
  const ROW = [], COL = [], BOX = [];
  for (let i = 0; i < 81; i++) { ROW[i] = Math.floor(i / 9); COL[i] = i % 9; BOX[i] = Math.floor(ROW[i] / 3) * 3 + Math.floor(COL[i] / 3); }
  // PEERS[i] = the 20 other squares that share a row, column or box with square i (they can't hold the same number).
  const PEERS = [];
  for (let i = 0; i < 81; i++) {
    PEERS[i] = [];
    for (let j = 0; j < 81; j++) if (j !== i && (ROW[j] === ROW[i] || COL[j] === COL[i] || BOX[j] === BOX[i])) PEERS[i].push(j);
  }

  /* ---------- creating a puzzle ---------- */
  // Counts the 1-bits in a number (used to count how many digits a square could still hold).
  const popcnt = m => { let c = 0; while (m) { m &= m - 1; c++; } return c; };
  // Fisher–Yates shuffle (randomly reorders an array in place).
  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

  // "Masks" remember which digits are already used in each row / column / box, one bit per digit (bit 0 = digit 1).
  function makeMasks(g) {
    const m = { r: Array(9).fill(0), c: Array(9).fill(0), b: Array(9).fill(0) };
    for (let i = 0; i < 81; i++) if (g[i]) { const bit = 1 << (g[i] - 1); m.r[ROW[i]] |= bit; m.c[COL[i]] |= bit; m.b[BOX[i]] |= bit; }
    return m;
  }
  /*
   * THE SOLVER (backtracking search). It looks for the empty square with the FEWEST possible digits, tries each one,
   * and recurses. It is used two ways:
   *   • keep = true : fill the grid with a random valid solution (digits are tried in random order) and stop at the first one.
   *   • keep = false: just COUNT solutions (stopping at 'limit') — the generator uses this to be sure a puzzle has exactly one.
   * Returns how many solutions were found (up to limit).
   */
  function search(g, m, limit, keep) {
    let best = -1, bestMask = 0, bestN = 10;
    for (let i = 0; i < 81; i++) {
      if (g[i]) continue;
      const mask = ~(m.r[ROW[i]] | m.c[COL[i]] | m.b[BOX[i]]) & 511;   // digits still allowed here
      const n = popcnt(mask);
      if (n < bestN) { best = i; bestMask = mask; bestN = n; if (n <= 1) break; }
    }
    if (best < 0) return 1;     // no empty squares left: solved
    if (bestN === 0) return 0;  // a square with no possible digit: dead end
    const digits = [];
    for (let d = 1; d <= 9; d++) if (bestMask >> (d - 1) & 1) digits.push(d);
    if (keep) shuffle(digits);
    let count = 0;
    for (const d of digits) {
      const bit = 1 << (d - 1);
      g[best] = d; m.r[ROW[best]] |= bit; m.c[COL[best]] |= bit; m.b[BOX[best]] |= bit;
      const r = search(g, m, limit - count, keep);
      if (r > 0 && keep) return r;                       // keep the filled grid as-is
      g[best] = 0; m.r[ROW[best]] &= ~bit; m.c[COL[best]] &= ~bit; m.b[BOX[best]] &= ~bit;   // undo and try the next digit
      count += r;
      if (count >= limit) break;
    }
    return count;
  }
  // Number of solutions of a puzzle (stops counting at 2 — we only care whether it is exactly 1).
  function countSolutions(puzzle) { const g = puzzle.slice(); return search(g, makeMasks(g), 2, false); }

  /*
   * THE GENERATOR. 1) Build a full random valid grid. 2) Visit the squares in random order and try erasing each one;
   * keep it erased only if the puzzle STILL has exactly one solution. Stop when the difficulty's clue count is reached
   * (or when no more squares can be erased safely). Because the solution is always unique, a puzzle never needs guessing luck.
   */
  function generate(diff) {
    const full = Array(81).fill(0);
    search(full, makeMasks(full), 1, true);
    const puzzle = full.slice();
    let clues = 81;
    for (const i of shuffle(Array.from({ length: 81 }, (_, k) => k))) {
      if (clues <= CLUES[diff]) break;
      const keep = puzzle[i];
      puzzle[i] = 0;
      if (countSolutions(puzzle) === 1) clues--; else puzzle[i] = keep;
    }
    return { puzzle, solution: full };
  }

  /* ---------- game state ---------- */
  let diff = prefs.diff;
  let given = [], solution = [], vals = [], notes = [];
  let selected = -1;          // index of the selected square (-1 = none)
  let noteMode = false;       // true = number buttons write pencil notes instead of numbers
  let mistakes = 0, hints = 0, moves = 0;   // moves = numbers/notes the player has entered (used to decide if an abandoned game counts)
  let history = [];           // undo snapshots {vals, notes}
  let status = 'playing';     // 'playing' | 'won' | 'lost'
  let paused = false;
  let elapsed = 0;            // milliseconds played so far
  let lastTs = 0;             // when the timer last ticked (so we only count visible, un-paused time)
  let counted = false;        // has this puzzle already been added to the scoreboard?

  // Save the whole game so a refresh (or leaving the page) doesn't lose it.
  const save = () => store.set('sudoku-game', { diff, given, solution, vals, notes, mistakes, hints, moves, status, elapsed, counted });

  // Start a brand-new puzzle of the chosen difficulty.
  function newGame() {
    abandonIfNeeded();
    const g = generate(diff);
    given = g.puzzle; solution = g.solution;
    vals = given.slice(); notes = Array(81).fill(0);
    selected = -1; noteMode = false; paused = false;
    mistakes = 0; hints = 0; moves = 0; history = [];
    status = 'playing'; elapsed = 0; counted = false; lastTs = Date.now();
    hideOverlay(); setMsg(''); render(); save();
  }
  // Same puzzle again from the start (used by "Try again" after losing).
  function restartSame() {
    vals = given.slice(); notes = Array(81).fill(0);
    selected = -1; noteMode = false; paused = false;
    mistakes = 0; hints = 0; moves = 0; history = [];
    status = 'playing'; elapsed = 0; counted = false; lastTs = Date.now();
    hideOverlay(); setMsg(''); render(); save();
  }
  // If the player leaves a puzzle they had really started (5+ entries) and not finished, it counts as a played game and breaks the streak.
  function abandonIfNeeded() {
    if (given.length && status === 'playing' && !counted && moves >= 5) { counted = true; data.played++; data.streak = 0; saveData(); renderStats(); }
  }
  // Load a saved game (returns false if there isn't a valid one).
  function restore() {
    const s = store.get('sudoku-game', null);
    const ok = a => Array.isArray(a) && a.length === 81;
    if (!s || !ok(s.given) || !ok(s.solution) || !ok(s.vals) || !ok(s.notes) || !CLUES[s.diff]) return false;
    diff = s.diff; prefs.diff = diff;
    given = s.given; solution = s.solution; vals = s.vals; notes = s.notes;
    mistakes = s.mistakes | 0; hints = s.hints | 0; moves = s.moves | 0;
    status = s.status || 'playing'; elapsed = s.elapsed || 0; counted = !!s.counted;
    selected = -1; noteMode = false; paused = false; history = []; lastTs = Date.now();
    return true;
  }

  /* ---------- actions ---------- */
  // A square is "locked" if it is a printed number or already holds the correct number (correct numbers can't be changed).
  const locked = i => given[i] !== 0 || (vals[i] !== 0 && vals[i] === solution[i]);
  const canPlay = () => status === 'playing' && !paused;
  // Remember the board before a change so Undo can go back.
  function pushHistory() { history.push({ vals: vals.slice(), notes: notes.slice() }); if (history.length > HISTORY_MAX) history.shift(); }

  function select(i) {
    selected = i;
    sfx.select(); render();
  }

  // The player pressed a number (pad or keyboard).
  function enter(d) {
    if (!canPlay()) return;
    if (selected < 0) { setMsg('Tap a square first.'); return; }
    const i = selected;
    if (locked(i)) { setMsg(given[i] ? 'That number is already printed.' : 'That one is already correct!'); return; }
    setMsg('');
    if (noteMode) {
      // Notes mode: toggle this digit's pencil mark (only on empty squares).
      if (vals[i]) { setMsg('Erase the number first to write notes.'); return; }
      pushHistory(); notes[i] ^= 1 << (d - 1); moves++;
      sfx.note(); render(); save(); return;
    }
    if (vals[i] === d) return;
    pushHistory();
    vals[i] = d; notes[i] = 0; moves++;
    if (d !== solution[i]) {
      // Wrong number: it stays on the board in red until erased, and costs a mistake.
      mistakes++;
      sfx.wrong(); buzz(60);
      if (mistakes >= MAX_MISTAKES) { render(); finish(false); return; }
    } else {
      afterCorrect(i, d);
    }
    render(); save();
    if (status === 'playing' && solved()) finish(true);
  }
  // A correct number was placed: remove that digit from the pencil notes of every square that sees it, and play a nicer sound if it completed something.
  function afterCorrect(i, d) {
    const bit = 1 << (d - 1);
    for (const p of PEERS[i]) notes[p] &= ~bit;
    const complete = unit => unit.every(k => vals[k] === solution[k]);
    const row = [], col = [], box = [];
    for (let k = 0; k < 81; k++) { if (ROW[k] === ROW[i]) row.push(k); if (COL[k] === COL[i]) col.push(k); if (BOX[k] === BOX[i]) box.push(k); }
    if (complete(row) || complete(col) || complete(box)) sfx.done(); else sfx.place();
    const el = cells[i]; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');   // restart the pop animation
  }
  const solved = () => vals.every((v, i) => v === solution[i]);

  // Erase the selected square (a wrong number or its pencil notes). Printed and correct numbers can't be erased.
  function erase() {
    if (!canPlay() || selected < 0) return;
    const i = selected;
    if (locked(i) || (!vals[i] && !notes[i])) return;
    pushHistory(); vals[i] = 0; notes[i] = 0;
    sfx.erase(); setMsg(''); render(); save();
  }
  // Undo the last change. (A mistake you already made stays counted.)
  function undo() {
    if (!canPlay() || !history.length) return;
    const h = history.pop(); vals = h.vals; notes = h.notes;
    sfx.erase(); render(); save();
  }
  function toggleNotes() { noteMode = !noteMode; render(); }

  // Hint: fills in one correct number. Uses the selected square if it needs one, otherwise a random square that is empty or wrong.
  function hint() {
    if (!canPlay()) return;
    if (hints >= MAX_HINTS) { setMsg('No hints left for this puzzle.'); return; }
    let i = selected;
    if (i < 0 || locked(i)) {
      const open = [];
      for (let k = 0; k < 81; k++) if (!locked(k)) open.push(k);
      if (!open.length) return;
      i = open[Math.floor(Math.random() * open.length)];
    }
    pushHistory();
    hints++; vals[i] = solution[i]; notes[i] = 0; selected = i;
    afterCorrect(i, solution[i]); sfx.hint(); setMsg('Hint used: ' + (MAX_HINTS - hints) + ' left.');
    render(); save();
    if (solved()) finish(true);
  }

  // The puzzle ended: won = true when every square is correct, false when the mistake limit was reached.
  function finish(won) {
    tickTimer();                       // bank the last fraction of a second before the clock stops
    status = won ? 'won' : 'lost'; lastTs = 0;
    if (!counted) {
      counted = true; data.played++;
      if (won) {
        data.won++; data.streak++; data.bestStreak = Math.max(data.bestStreak, data.streak);
        // Only puzzles solved without hints can set a best time.
        if (hints === 0 && (data.best[diff] == null || elapsed < data.best[diff])) data.best[diff] = elapsed;
      } else data.streak = 0;
      saveData();
    }
    save(); renderStats(); render();
    if (won) { sfx.win(); buzz([60, 40, 60]); } else { sfx.lose(); buzz(200); }
    setTimeout(() => { if (status === (won ? 'won' : 'lost')) showOverlay(won ? 'won' : 'lost'); }, 450);
  }

  /* ---------- timer ---------- */
  const fmt = ms => { const s = Math.floor(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  // Adds the time since the last tick — but only while the puzzle is being played, visible and not paused.
  function tickTimer() {
    const now = Date.now();
    if (status === 'playing' && !paused && !document.hidden && lastTs) elapsed += now - lastTs;
    lastTs = now;
    $('time').textContent = fmt(elapsed);
  }
  setInterval(() => { if (status === 'playing' && !paused) { tickTimer(); } else lastTs = Date.now(); }, 250);
  // Auto-pause when the player switches tabs or apps; the time while away is not counted.
  document.addEventListener('visibilitychange', () => { if (document.hidden) { tickTimer(); if (status === 'playing' && !paused) { paused = true; render(); showOverlay('paused'); } } });
  function togglePause() {
    if (status !== 'playing') return;
    tickTimer(); paused = !paused; lastTs = Date.now();
    if (paused) showOverlay('paused'); else hideOverlay();
    render(); save();
  }

  /* ---------- drawing ---------- */
  const boardEl = $('board');
  const cells = [];   // the 81 square elements; each holds a .v (the number) and a .nt (the 9 pencil-note digits)
  // Build the 81 squares once at start-up. .br / .bb add the thicker lines between 3×3 boxes.
  function buildBoard() {
    for (let i = 0; i < 81; i++) {
      const c = document.createElement('div');
      c.className = 'cell' + (COL[i] % 3 === 2 ? ' br' : '') + (ROW[i] % 3 === 2 ? ' bb' : '');
      c.dataset.i = i; c.setAttribute('role', 'gridcell');
      const v = document.createElement('span'); v.className = 'v';
      const nt = document.createElement('span'); nt.className = 'nt';
      for (let k = 0; k < 9; k++) nt.appendChild(document.createElement('i'));
      c.append(v, nt);
      boardEl.appendChild(c); cells.push(c);
    }
  }
  // Build the 1–9 number pad once.
  function buildPad() {
    const pad = $('pad');
    for (let d = 1; d <= 9; d++) {
      const b = document.createElement('button');
      b.dataset.d = d; b.setAttribute('aria-label', 'Number ' + d);
      b.innerHTML = d + '<small></small>';
      pad.appendChild(b);
    }
  }
  // Redraw everything from the state arrays: squares, number pad counts, tool buttons, HUD.
  function render() {
    const selVal = selected >= 0 ? vals[selected] : 0;
    for (let i = 0; i < 81; i++) {
      const c = cells[i], v = vals[i];
      const peer = selected >= 0 && i !== selected && (ROW[i] === ROW[selected] || COL[i] === COL[selected] || BOX[i] === BOX[selected]);
      c.classList.toggle('given', given[i] !== 0);
      c.classList.toggle('sel', i === selected);
      c.classList.toggle('peer', peer);
      c.classList.toggle('same', !!selVal && v === selVal && i !== selected);
      c.classList.toggle('bad', v !== 0 && v !== solution[i]);
      // While paused the numbers are hidden so you can't study the board with the clock stopped.
      const show = !paused;
      c.firstChild.textContent = v && show ? v : '';
      const nt = c.lastChild.children;
      for (let k = 0; k < 9; k++) nt[k].textContent = (!v && show && (notes[i] >> k & 1)) ? k + 1 : '';
    }
    // Number pad: show how many of each digit are still missing; a finished digit is greyed out.
    const placed = Array(10).fill(0);
    for (let i = 0; i < 81; i++) if (vals[i] && vals[i] === solution[i]) placed[vals[i]]++;
    $('pad').querySelectorAll('button').forEach(b => {
      const d = +b.dataset.d, left = 9 - placed[d];
      b.lastChild.textContent = left > 0 ? left : '';
      b.disabled = left <= 0 || status !== 'playing';
    });
    $('mistakes').textContent = mistakes + '/' + MAX_MISTAKES;
    $('mistakes').parentNode.classList.toggle('low', mistakes >= MAX_MISTAKES - 1 && mistakes > 0);
    $('time').textContent = fmt(elapsed);
    $('undoBtn').disabled = !history.length || status !== 'playing';
    $('notesBtn').setAttribute('aria-pressed', noteMode);
    $('notesBtn').lastChild.textContent = 'Notes: ' + (noteMode ? 'On' : 'Off');
    $('hintBtn').lastChild.textContent = 'Hint (' + (MAX_HINTS - hints) + ')';
    $('hintBtn').disabled = status !== 'playing' || hints >= MAX_HINTS;
    $('eraseBtn').disabled = status !== 'playing';
    $('pauseBtn').querySelector('b').textContent = paused ? '▶' : '⏸';
    $('pauseBtn').firstChild.textContent = paused ? 'Resume' : 'Pause';
    $('pauseBtn').disabled = status !== 'playing';
    $('soundBtn').setAttribute('aria-pressed', prefs.sound);
    $('soundBtn').textContent = prefs.sound ? '🔊 Sound' : '🔇 Muted';
    document.querySelectorAll('#diffSeg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.diff === diff));
  }
  // Status line under the board.
  function setMsg(t) { $('msg').textContent = t; }

  // Scoreboard tiles.
  function renderStats() {
    const rate = data.played ? Math.round(data.won / data.played * 100) + '%' : '–';
    const tiles = [
      ['Played', data.played], ['Won', data.won], ['Win rate', rate],
      ['Win streak', data.streak], ['Best streak', data.bestStreak],
      ['Best ' + LABEL[diff], data.best[diff] == null ? '–' : fmt(data.best[diff])]
    ];
    const box = $('stats'); box.textContent = '';
    for (const [label, value] of tiles) {
      const d = document.createElement('div'); d.className = 'stat';
      const s = document.createElement('span'); s.textContent = label;
      const b = document.createElement('b'); b.textContent = value;
      d.append(s, b); box.appendChild(d);
    }
  }

  // Tiny helper to create an element with a class and text.
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  // The card over the board: 'won', 'lost' or 'paused'.
  function showOverlay(kind) {
    const o = $('overlay'); o.textContent = ''; o.hidden = false;
    if (kind === 'paused') {
      o.append(el('h3', '', 'Paused'), el('p', '', 'Your numbers are hidden while the clock is stopped.'));
      const b = el('button', 'btn', '▶ Resume'); b.onclick = togglePause; o.append(b);
      return;
    }
    if (kind === 'won') {
      o.append(el('h3', '', '🎉 Solved!'));
      const chips = el('div', 'chips');
      chips.append(el('span', '', '⏱ ' + fmt(elapsed)), el('span', '', '✖ ' + mistakes + ' mistake' + (mistakes === 1 ? '' : 's')), el('span', '', '💡 ' + hints + ' hint' + (hints === 1 ? '' : 's')));
      o.append(chips);
      if (hints === 0 && data.best[diff] === elapsed) o.append(el('p', '', '🏆 New best time for ' + LABEL[diff] + '!'));
    } else {
      o.append(el('h3', '', 'Out of mistakes'), el('p', '', 'You used all ' + MAX_MISTAKES + ' mistakes. Want to try this puzzle again?'));
    }
    const row = el('div', 'row');
    if (kind === 'lost') { const t = el('button', 'btn', 'Try again'); t.onclick = restartSame; row.append(t); }
    const n = el('button', kind === 'lost' ? 'btn alt' : 'btn', 'New puzzle'); n.onclick = newGame; row.append(n);
    o.append(row);
  }
  function hideOverlay() { $('overlay').hidden = true; $('overlay').textContent = ''; }

  /* ---------- input ---------- */
  // Tap / click a square to select it (pointerdown makes it feel instant on phones).
  boardEl.addEventListener('pointerdown', e => {
    const c = e.target.closest('.cell');
    if (!c || !canPlay()) return;
    e.preventDefault();
    select(+c.dataset.i);
  });
  // Number pad buttons.
  $('pad').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.disabled) enter(+b.dataset.d); });
  // Keyboard: 1–9 enter a number; 0 / Backspace / Delete erase; arrows move; N notes; Z undo; H hint; P pause.
  // Ignored when Ctrl/Cmd/Alt is held so browser shortcuts still work.
  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k >= '1' && k <= '9') { enter(+k); return; }
    const arrows = { ArrowUp: -9, ArrowDown: 9, ArrowLeft: -1, ArrowRight: 1 };
    if (k in arrows) {
      e.preventDefault();
      if (!canPlay()) return;
      if (selected < 0) { select(40); return; }
      const r = ROW[selected] + (k === 'ArrowUp' ? -1 : k === 'ArrowDown' ? 1 : 0);
      const c = COL[selected] + (k === 'ArrowLeft' ? -1 : k === 'ArrowRight' ? 1 : 0);
      if (r >= 0 && r < 9 && c >= 0 && c < 9) select(r * 9 + c);
      return;
    }
    if (k === 'Backspace' || k === 'Delete' || k === '0') { e.preventDefault(); erase(); }
    else if (k === 'n' || k === 'N') toggleNotes();
    else if (k === 'z' || k === 'Z' || k === 'u' || k === 'U') undo();
    else if (k === 'h' || k === 'H') hint();
    else if (k === 'p' || k === 'P') togglePause();
  });
  // After a mouse click, un-focus the button so pressing Space/Enter doesn't re-trigger it.
  document.addEventListener('click', e => { const b = e.target.closest('button'); if (b && e.detail > 0) b.blur(); });

  /* ---------- controls ---------- */
  document.querySelectorAll('#diffSeg button').forEach(b => b.onclick = () => {
    if (b.dataset.diff === diff) return;
    diff = b.dataset.diff; prefs.diff = diff; savePrefs();
    newGame(); renderStats();
  });
  $('newBtn').onclick = () => {
    // Ask first if the puzzle is well under way, so a stray tap doesn't throw away progress.
    const inProgress = status === 'playing' && moves >= 8;
    if (inProgress && !confirm('Start a new puzzle? Your current one will be lost.')) return;
    newGame();
  };
  $('undoBtn').onclick = undo;
  $('eraseBtn').onclick = erase;
  $('notesBtn').onclick = toggleNotes;
  $('hintBtn').onclick = hint;
  $('pauseBtn').onclick = togglePause;
  $('soundBtn').onclick = () => { prefs.sound = !prefs.sound; savePrefs(); render(); if (prefs.sound) sfx.place(); };
  $('resetScores').onclick = () => {
    if (!confirm('Reset your Sudoku scoreboard?')) return;
    data.played = 0; data.won = 0; data.streak = 0; data.bestStreak = 0; data.best = { easy: null, medium: null, hard: null };
    saveData(); renderStats();
  };
  // Save when the page is hidden/closed so the timer value is stored too.
  window.addEventListener('pagehide', () => { tickTimer(); if (given.length) save(); });

  /* ---------- start ---------- */
  // Start-up: build the empty board and pad, then resume the saved puzzle (or make a new one).
  buildBoard(); buildPad(); renderStats();
  if (restore()) {
    render();
    if (status === 'won' || status === 'lost') showOverlay(status);
  } else {
    newGame();
  }
})();
