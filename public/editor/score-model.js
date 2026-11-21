// Score model for the editor: alphaTex (.atex) parsing/serialising and the
// editing primitives (overwrite, split across bars, ties, re-barring).
// Plain script: exposes `ScoreModel` on window, and module.exports for Node tests.
(function (root) {
  'use strict';

  const WHOLE = 1920; // ticks per whole note (quarter = 480)
  const STEPS = 'CDEFGAB';
  const STEP_SEMIS = [0, 2, 4, 5, 7, 9, 11];
  const SHARP_ORDER = 'FCGDAEB';
  const FLAT_ORDER = 'BEADGCF';
  const KEY_NAMES = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
  const MINOR_NAMES = ['Abm', 'Ebm', 'Bbm', 'Fm', 'Cm', 'Gm', 'Dm', 'Am', 'Em', 'Bm', 'F#m', 'C#m', 'G#m', 'D#m', 'A#m'];
  const DURS = [1, 2, 4, 8, 16, 32];

  // ---------- durations ----------
  function ticksOf(dur, dots) {
    const base = WHOLE / dur;
    return dots === 2 ? base * 1.75 : dots === 1 ? base * 1.5 : base;
  }
  // Note values from longest to shortest, used to split arbitrary lengths.
  const VALUES = [];
  for (const dur of DURS) for (const dots of [1, 0]) {
    if (dur === 32 && dots) continue;
    VALUES.push({ dur, dots, ticks: ticksOf(dur, dots) });
  }
  VALUES.sort((a, b) => b.ticks - a.ticks);

  // Split a length into displayable note values (greedy, longest first).
  function decompose(ticks) {
    const out = [];
    let left = ticks;
    while (left > 0) {
      const v = VALUES.find((x) => x.ticks <= left);
      if (!v) break; // shorter than a 32nd: drop the remainder
      out.push({ dur: v.dur, dots: v.dots });
      left -= v.ticks;
    }
    return out;
  }

  // ---------- pitch ----------
  const diatonic = (n) => n.oct * 7 + STEPS.indexOf(n.step);
  const fromDiatonic = (d, alt) => ({ step: STEPS[((d % 7) + 7) % 7], oct: Math.floor(d / 7), alt: alt || 0 });
  const midiOf = (n) => 12 * (n.oct + 1) + STEP_SEMIS[STEPS.indexOf(n.step)] + n.alt;
  const altStr = (a) => ({ '-2': 'bb', '-1': 'b', 0: '', 1: '#', 2: '##' })[a];
  const pitchName = (n) => n.step + altStr(n.alt) + n.oct;

  // Accidental a step gets from the key signature (fifths > 0 sharps, < 0 flats).
  function keyAlt(fifths, step) {
    if (fifths > 0 && SHARP_ORDER.slice(0, fifths).includes(step)) return 1;
    if (fifths < 0 && FLAT_ORDER.slice(0, -fifths).includes(step)) return -1;
    return 0;
  }
  const keyName = (fifths) => KEY_NAMES[fifths + 7];
  function parseKey(name) {
    const n = String(name).replace(/major|maj/i, '').trim();
    let i = KEY_NAMES.findIndex((k) => k.toLowerCase() === n.toLowerCase());
    if (i >= 0) return i - 7;
    i = MINOR_NAMES.findIndex((k) => k.toLowerCase() === n.toLowerCase().replace(/minor|min/, 'm'));
    return i >= 0 ? i - 7 : 0;
  }

  // ---------- score helpers ----------
  function barLen(score, b) {
    if (b === 0 && score.pickup) return score.pickup;
    return (score.timeNum * WHOLE) / score.timeDen;
  }
  const evTicks = (ev) => ticksOf(ev.dur, ev.dots);
  const restEv = (v) => ({ dur: v.dur, dots: v.dots, rest: true, notes: [] });
  const restsFor = (ticks) => decompose(ticks).map(restEv);
  const clone = (x) => JSON.parse(JSON.stringify(x));

  function barStart(score, b) {
    let t = 0;
    for (let i = 0; i < b; i++) t += barLen(score, i);
    return t;
  }
  function totalTicks(score) {
    return barStart(score, score.staves[0].bars.length);
  }
  // Bar index + local tick for an absolute tick.
  function barAt(score, abs) {
    let b = 0, t = abs;
    const n = score.staves[0].bars.length;
    while (b < n && t >= barLen(score, b)) { t -= barLen(score, b); b++; }
    return { bar: b, tick: t };
  }

  // Flat list of a staff's events with absolute start ticks.
  function eventsOf(score, s) {
    const out = [];
    let abs = 0;
    score.staves[s].bars.forEach((bar, b) => {
      let t = 0;
      bar.forEach((ev, i) => {
        out.push({ bar: b, ev: i, start: abs + t, ticks: evTicks(ev), e: ev });
        t += evTicks(ev);
      });
      abs += barLen(score, b);
    });
    return out;
  }

  function addBars(score, count) {
    for (let k = 0; k < count; k++) {
      const len = barLen(score, score.staves[0].bars.length);
      for (const st of score.staves) st.bars.push(restsFor(len));
    }
  }

  function newScore(opts = {}) {
    const score = {
      title: opts.title || 'Untitled',
      subtitle: opts.subtitle || '',
      tempo: opts.tempo || 100,
      keyFifths: opts.keyFifths || 0,
      timeNum: opts.timeNum || 4,
      timeDen: opts.timeDen || 4,
      pickup: opts.pickup || 0,
      staves: [{ clef: 'G2', bars: [] }, { clef: 'F4', bars: [] }],
    };
    addBars(score, opts.bars || 16);
    return score;
  }

  // Overwrite [t, t+len) of one bar with `ev` (len must equal evTicks(ev)).
  // Events cut at the start keep their head; events cut at the end leave a rest.
  function overwriteInBar(bar, t, ev) {
    const len = evTicks(ev);
    const end = t + len;
    const out = [];
    let pos = 0;
    let placed = false;
    for (const e of bar) {
      const s = pos, f = pos + evTicks(e);
      pos = f;
      if (f <= t) { out.push(e); continue; }
      if (s < t) { // head survives
        const head = decompose(t - s);
        head.forEach((v, i) => out.push(e.rest ? restEv(v) : {
          ...v, rest: false, notes: e.notes.map((n) => ({ ...n, tied: i > 0 ? true : n.tied })),
        }));
      }
      if (!placed && f > t) { out.push(ev); placed = true; }
      if (f > end) { // tail becomes rest
        const tailStart = Math.max(s, end);
        if (s >= end) out.push(e);
        else out.push(...restsFor(f - tailStart));
      }
    }
    if (!placed) out.push(ev);
    return out;
  }

  // Write a note/rest of `ticks` length at absolute tick `abs` on staff `s`,
  // splitting it across barlines with ties. Appends bars as needed.
  // Returns { start: abs tick of the first piece, end: abs tick after }.
  function writeAt(score, s, abs, tmpl, ticks, preferred) {
    let left = ticks, at = abs, first = true;
    while (left > 0) {
      while (barAt(score, at).bar >= score.staves[0].bars.length) addBars(score, 1);
      let { bar, tick } = barAt(score, at);
      const avail = barLen(score, bar) - tick;
      const take = Math.min(left, avail);
      const pieces = preferred && take === ticks ? [preferred] : decompose(take);
      for (const v of pieces) {
        const ev = {
          dur: v.dur, dots: v.dots, rest: !!tmpl.rest,
          notes: tmpl.rest ? [] : tmpl.notes.map((n) => ({ ...n, tied: first ? !!n.tied : true })),
        };
        score.staves[s].bars[bar] = overwriteInBar(score.staves[s].bars[bar], tick, ev);
        tick += evTicks(ev);
        first = false;
      }
      left -= take;
      at += take;
    }
    return { start: abs, end: abs + ticks };
  }

  // Rebuild all bars after a time signature / pickup change, keeping the music.
  function rebar(score, timeNum, timeDen, pickup) {
    const streams = score.staves.map((_, s) => eventsOf(score, s).map((x) => x.e));
    const total = Math.max(...streams.map((st) => st.reduce((a, e) => a + evTicks(e), 0)));
    score.timeNum = timeNum;
    score.timeDen = timeDen;
    score.pickup = pickup;
    for (const st of score.staves) st.bars = [];
    addBars(score, 1);
    while (totalTicks(score) < total) addBars(score, 1);
    streams.forEach((stream, s) => {
      let abs = 0;
      for (const e of stream) {
        const t = evTicks(e);
        writeAt(score, s, abs, e, t, { dur: e.dur, dots: e.dots });
        abs += t;
      }
    });
  }

  // ---------- alphaTex parsing ----------
  function tokenize(src) {
    const re = /\\(\w+)|"((?:[^"\\]|\\.)*)"|\{([^}]*)\}|(\()|(\))|(\|)|:(\d+)|\.(\d+)|\*(\d+)|([A-Za-z][A-Za-z#]*-?\d*)|(-?\d+(?:\.\d+)?)|\/\/[^\n]*|(\S)/g;
    const out = [];
    let m;
    while ((m = re.exec(src))) {
      const [, cmd, str, fx, lp, rp, bar, setDur, dur, mul, word, num, junk] = m;
      if (cmd) out.push({ t: 'cmd', v: cmd.toLowerCase(), glued: src[re.lastIndex] === '(' });
      else if (str !== undefined) out.push({ t: 'str', v: str });
      else if (fx !== undefined) out.push({ t: 'fx', v: fx.trim().split(/\s+/).filter(Boolean) });
      else if (lp) out.push({ t: '(' });
      else if (rp) out.push({ t: ')' });
      else if (bar) out.push({ t: '|' });
      else if (setDur) out.push({ t: 'setdur', v: +setDur });
      else if (dur) out.push({ t: 'dur', v: +dur });
      else if (mul) out.push({ t: 'mul', v: +mul });
      else if (word) out.push({ t: 'word', v: word });
      else if (num) out.push({ t: 'num', v: +num });
      else if (junk && junk !== '.') out.push({ t: 'junk', v: junk });
    }
    return out;
  }

  function parseNoteWord(w) {
    const m = /^([A-Ga-g])(##|#|bb|b)?(-?\d)$/.exec(w);
    if (!m) return null;
    const alt = { '#': 1, '##': 2, b: -1, bb: -2 }[m[2]] || 0;
    return { step: m[1].toUpperCase(), oct: +m[3], alt };
  }

  function parseAtex(src) {
    const tk = tokenize(src);
    let i = 0;
    const peek = () => tk[i];
    const next = () => tk[i++];
    const score = {
      title: '', subtitle: '', tempo: 120, keyFifths: 0, timeNum: 4, timeDen: 4, pickup: 0, staves: [],
    };
    let staff = null, bar = null, curDur = 4, sawTs = false, pickupBar = false;

    const args = (cmd) => {
      const out = [];
      if (cmd.glued && peek()?.t === '(') {
        next();
        while (peek() && peek().t !== ')') out.push(next());
        next();
      } else {
        while (peek() && ['str', 'num'].includes(peek().t)) out.push(next());
        if (!out.length && peek()?.t === 'word' && ['ks', 'clef', 'instrument', 'tuning'].includes(cmd.v)) out.push(next());
        if (peek()?.t === 'fx') next();
      }
      return out;
    };
    const ensureStaff = () => {
      if (!staff) {
        staff = { clef: score.staves.length ? 'F4' : 'G2', bars: [] };
        score.staves.push(staff);
        bar = [];
        curDur = 4;
      }
    };
    const endBar = () => {
      if (bar.length) staff.bars.push(bar);
      bar = [];
    };
    const readNote = () => {
      const w = next();
      if (w.t === 'num') throw new Error('Guitar tab notes (fret.string) cannot be edited yet — only piano scores.');
      const n = parseNoteWord(w.v);
      if (!n) throw new Error(`Unrecognised note "${w.v}"`);
      if (peek()?.t === 'fx') { n.tied = next().v.includes('t'); if (!n.tied) delete n.tied; }
      return n;
    };

    while (i < tk.length) {
      const t = peek();
      if (t.t === 'cmd') {
        next();
        const a = args(t);
        const v = a[0]?.v;
        switch (t.v) {
          case 'title': score.title = v || ''; break;
          case 'subtitle': case 'artist': if (!score.subtitle) score.subtitle = v || ''; break;
          case 'tempo': score.tempo = +v || 120; break;
          case 'staff': case 'track':
            if (staff) endBar();
            staff = null;
            if (t.v === 'staff') ensureStaff();
            break;
          case 'clef': ensureStaff(); staff.clef = /^(f|bass)/i.test(v) ? 'F4' : 'G2'; break;
          case 'ks': score.keyFifths = parseKey(v); break;
          case 'ts':
            if (!sawTs && a.length >= 2) { score.timeNum = +a[0].v; score.timeDen = +a[1].v; sawTs = true; }
            break;
          case 'ac': if (score.staves.length <= 1 && !(staff && staff.bars.length)) pickupBar = true; break;
          default: break; // instrument, tuning, etc. are ignored
        }
        continue;
      }
      ensureStaff();
      if (t.t === '|') { next(); endBar(); continue; }
      if (t.t === 'setdur') { next(); curDur = t.v; continue; }
      if (t.t === 'fx' || t.t === 'junk') { next(); continue; }
      if (t.t === 'str') { next(); continue; }
      // a beat
      let ev;
      if (t.t === '(') {
        next();
        const notes = [];
        while (peek() && peek().t !== ')') notes.push(readNote());
        next();
        ev = { rest: false, notes };
      } else if (t.t === 'word' && /^r$/i.test(t.v)) {
        next();
        ev = { rest: true, notes: [] };
      } else if (t.t === 'word' || t.t === 'num') {
        ev = { rest: false, notes: [readNote()] };
      } else { next(); continue; }
      if (peek()?.t === 'dur') curDur = next().v;
      if (!DURS.includes(curDur)) throw new Error(`Unsupported duration 1/${curDur}`);
      ev.dur = curDur;
      ev.dots = 0;
      let repeat = 1;
      while (peek() && (peek().t === 'fx' || peek().t === 'mul')) {
        const x = next();
        if (x.t === 'mul') repeat = x.v;
        else if (x.v.includes('dd')) ev.dots = 2;
        else if (x.v.includes('d')) ev.dots = 1;
      }
      ev.notes.sort((a, b) => diatonic(a) - diatonic(b));
      for (let r = 0; r < repeat; r++) bar.push(r ? clone(ev) : ev);
    }
    if (staff) endBar();
    if (!score.staves.length) throw new Error('No notes found');
    if (score.staves.length > 2) score.staves.length = 2;
    if (score.staves.length === 1) score.staves.push({ clef: 'F4', bars: [] });

    // A first bar shorter than the time signature is a pickup even without \ac.
    const first = score.staves.map((st) => (st.bars[0] || []).reduce((a, e) => a + evTicks(e), 0));
    if (first[0] && first.every((t) => !t || t === first[0]) && first[0] < barLen({ ...score, pickup: 0 }, 1)) pickupBar = true;
    if (pickupBar && score.staves[0].bars[0]) {
      score.pickup = score.staves[0].bars[0].reduce((a, e) => a + evTicks(e), 0);
      if (score.pickup >= barLen({ ...score, pickup: 0 }, 1)) score.pickup = 0;
    }
    // pad/trim every bar so durations add up, and equalise bar counts
    const n = Math.max(...score.staves.map((s) => s.bars.length));
    score.staves.forEach((st) => {
      while (st.bars.length < n) st.bars.push([]);
      st.bars = st.bars.map((bar, b) => fitBar(bar, barLen(score, b)));
    });
    return score;
  }

  function fitBar(bar, len) {
    const out = [];
    let t = 0;
    for (const e of bar) {
      const d = evTicks(e);
      if (t + d <= len) { out.push(e); t += d; }
      else { // too long: keep what fits
        decompose(len - t).forEach((v) => out.push(e.rest ? restEv(v) : { ...e, ...v }));
        t = len;
        break;
      }
    }
    if (t < len) out.push(...restsFor(len - t));
    return out;
  }

  // ---------- alphaTex writing ----------
  function serializeAtex(score) {
    const q = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    const lines = [
      `\\title(${q(score.title || 'Untitled')})`,
      score.subtitle ? `\\subtitle(${q(score.subtitle)})` : null,
      `\\tempo(${score.tempo})`,
      `\\track("Piano" "Pno.")`,
      `\\instrument("Acoustic Grand Piano")`,
    ].filter(Boolean);
    const noteStr = (n) => pitchName(n) + (n.tied ? '{t}' : '');
    const evStr = (e) => {
      const body = e.rest ? 'r' : e.notes.length === 1 ? noteStr(e.notes[0]) : '(' + e.notes.map(noteStr).join(' ') + ')';
      return body + '.' + e.dur + (e.dots === 2 ? '{dd}' : e.dots ? '{d}' : '');
    };
    score.staves.forEach((st) => {
      lines.push('\\staff {score}', `\\clef ${st.clef}`);
      const pre = [];
      if (score.keyFifths) pre.push(`\\ks ${keyName(score.keyFifths)}`);
      if (score.timeNum !== 4 || score.timeDen !== 4) pre.push(`\\ts(${score.timeNum} ${score.timeDen})`);
      if (score.pickup) pre.push('\\ac');
      const bars = st.bars.map((bar) => bar.map(evStr).join(' '));
      for (let b = 0; b < bars.length; b += 4) {
        const chunk = bars.slice(b, b + 4).join(' | ');
        const last = b + 4 >= bars.length;
        lines.push((b === 0 && pre.length ? pre.join(' ') + ' ' : '') + chunk + (last ? '' : ' |'));
      }
    });
    return lines.join('\n') + '\n';
  }

  const api = {
    WHOLE, STEPS, DURS, KEY_NAMES,
    ticksOf, decompose, diatonic, fromDiatonic, midiOf, pitchName, altStr, keyAlt, keyName, parseKey,
    barLen, barStart, barAt, totalTicks, evTicks, eventsOf, addBars, newScore, writeAt, rebar,
    parseAtex, serializeAtex, clone, restsFor,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ScoreModel = api;
})(typeof window !== 'undefined' ? window : globalThis);
