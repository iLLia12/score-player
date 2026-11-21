// Score Editor — notation editor with a keyboard-driven note-input workflow.
// Rendering: VexFlow (MIT). Model + .atex I/O: score-model.js.
(() => {
  'use strict';
  const M = window.ScoreModel;
  const VF = Vex.Flow;
  const $ = (id) => document.getElementById(id);

  // ---------- layout constants (logical px, before zoom) ----------
  const PAGE_W = 920;
  const MARGIN_X = 48;
  const TOP = 40;
  const STAVE_GAP = 95; // treble stave y → bass stave y
  const SYS_H = 235;
  const SEL = { fillStyle: '#2563eb', strokeStyle: '#2563eb' };
  const DUR_KEYS = { 2: 32, 3: 16, 4: 8, 5: 4, 6: 2, 7: 1 };
  const DUR_NAMES = { 1: 'Whole', 2: 'Half', 4: 'Quarter', 8: 'Eighth', 16: '16th', 32: '32nd' };

  // ---------- state ----------
  let score = M.newScore();
  let fileName = null;
  let dirty = false;
  let sel = null; // { s, a, b, note } — a/b: abs start ticks of first/last selected event; note: index in chord or -1
  let inputMode = false;
  let caret = null; // { s, abs } — where the next note goes
  let curDur = 4, curDots = 0, pendingAlt = null;
  let undoStack = [], redoStack = [];
  let clipboard = null;
  let zoom = 1;
  let regions = [], timeline = [];
  let library = [];

  // ---------- small helpers ----------
  const events = (s) => M.eventsOf(score, s);
  const total = () => M.totalTicks(score);
  function findEv(s, abs) {
    const list = events(s);
    return list.find((x) => x.start === abs)
      || list.find((x) => x.start <= abs && abs < x.start + x.ticks)
      || list[list.length - 1];
  }
  function selList() {
    if (!sel) return [];
    return events(sel.s).filter((x) => x.start >= sel.a && x.start <= sel.b);
  }
  const selEnd = () => { const l = selList(); return l.length ? l[l.length - 1].start + l[l.length - 1].ticks : 0; };
  const single = () => sel && sel.a === sel.b ? findEv(sel.s, sel.a) : null;
  const curTicks = () => M.ticksOf(curDur, curDots);
  const isTreble = (s) => score.staves[s].clef !== 'F4';

  function toast(msg, ms = 1800) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, ms);
  }
  function setMsg(msg) {
    $('st-msg').textContent = msg || '';
    clearTimeout(setMsg.timer);
    if (msg) setMsg.timer = setTimeout(() => { $('st-msg').textContent = ''; }, 2500);
  }

  // ---------- undo ----------
  function snapshot() { return JSON.stringify({ score, sel, caret }); }
  function restore(snap) {
    const o = JSON.parse(snap);
    score = o.score; sel = o.sel; caret = o.caret;
    syncScoreFields();
  }
  function edit(fn) {
    const before = snapshot();
    const result = fn();
    if (result === false) return;
    undoStack.push(before);
    if (undoStack.length > 300) undoStack.shift();
    redoStack = [];
    markDirty();
    render();
  }
  function undo() {
    if (!undoStack.length) return setMsg('Nothing to undo');
    redoStack.push(snapshot());
    restore(undoStack.pop());
    markDirty();
    render();
  }
  function redo() {
    if (!redoStack.length) return setMsg('Nothing to redo');
    undoStack.push(snapshot());
    restore(redoStack.pop());
    markDirty();
    render();
  }
  function markDirty(v = true) {
    dirty = v;
    $('dirty').hidden = !dirty;
  }

  // ---------- pitch helpers ----------
  function refPitch(s, abs) {
    const prev = events(s).filter((x) => x.start < abs && !x.e.rest).pop();
    if (prev) return M.diatonic(isTreble(s) ? prev.e.notes[prev.e.notes.length - 1] : prev.e.notes[0]);
    return M.diatonic(isTreble(s) ? { step: 'F', oct: 4 } : { step: 'F', oct: 3 }); // first note lands in the octave above middle C (treble) / below it (bass)
  }
  function nearest(step, refD) {
    const si = M.STEPS.indexOf(step);
    const oct = Math.round((refD - si) / 7);
    return M.fromDiatonic(oct * 7 + si, M.keyAlt(score.keyFifths, step));
  }
  const sortNotes = (notes) => notes.sort((a, b) => M.diatonic(a) - M.diatonic(b));
  function noteTmpl(notes) { return { rest: false, notes: notes.map((n) => ({ step: n.step, oct: n.oct, alt: n.alt })) }; }

  // ---------- note input ----------
  function writeAtCaret(tmpl, ticks) {
    const at = caret.abs;
    M.writeAt(score, caret.s, at, tmpl, ticks, { dur: curDur, dots: curDots });
    sel = { s: caret.s, a: at, b: at, note: tmpl.rest ? -1 : tmpl.notes.length - 1 };
    caret = { s: caret.s, abs: at + ticks };
  }

  function typeLetter(step, addToChord) {
    const ev = single();
    if (addToChord) {
      if (!ev) return setMsg('Select a note first');
      edit(() => {
        if (ev.e.rest) return letterReplace(ev, step);
        const top = ev.e.notes[ev.e.notes.length - 1];
        let d = M.diatonic(nearest(step, M.diatonic(top) + 4));
        while (d <= M.diatonic(top)) d += 7;
        const n = M.fromDiatonic(d, pendingAlt ?? M.keyAlt(score.keyFifths, step));
        if (!ev.e.notes.some((x) => M.midiOf(x) === M.midiOf(n))) ev.e.notes.push(n);
        sortNotes(ev.e.notes);
        sel.note = ev.e.notes.indexOf(n);
        pendingAlt = null;
        preview([n]);
      });
      return;
    }
    if (inputMode) {
      edit(() => {
        const n = nearest(step, refPitch(caret.s, caret.abs));
        if (pendingAlt !== null) n.alt = pendingAlt;
        pendingAlt = null;
        writeAtCaret(noteTmpl([n]), curTicks());
        preview([n]);
      });
      return;
    }
    if (!ev) return setMsg('Press N to start note input, or select a note');
    edit(() => letterReplace(ev, step));
  }
  // Change the pitch of the selected note (or turn a selected rest into a note).
  function letterReplace(ev, step) {
    const target = ev.e.rest ? null : ev.e.notes[Math.max(0, sel.note)] || ev.e.notes[0];
    const ref = target ? M.diatonic(target) : refPitch(sel.s, ev.start);
    const n = nearest(step, ref);
    if (pendingAlt !== null) { n.alt = pendingAlt; pendingAlt = null; }
    if (ev.e.rest) { ev.e.rest = false; ev.e.notes = [n]; sel.note = 0; }
    else {
      const i = ev.e.notes.indexOf(target);
      ev.e.notes[i] = n;
      sortNotes(ev.e.notes);
      sel.note = ev.e.notes.indexOf(n);
    }
    preview([n]);
  }

  function addInterval(k) { // k = 2..8 (2nd .. octave) above the top note
    const ev = single();
    if (!ev || ev.e.rest) return setMsg('Select a note first');
    edit(() => {
      const top = ev.e.notes[ev.e.notes.length - 1];
      const d = M.diatonic(top) + (k - 1);
      const n = M.fromDiatonic(d, M.keyAlt(score.keyFifths, M.STEPS[((d % 7) + 7) % 7]));
      if (!ev.e.notes.some((x) => M.midiOf(x) === M.midiOf(n))) ev.e.notes.push(n);
      sortNotes(ev.e.notes);
      sel.note = ev.e.notes.indexOf(n);
      preview([n]);
    });
  }

  function setDuration(d) {
    if (inputMode || !sel) { curDur = d; curDots = d === 32 ? 0 : curDots; updateUI(); return; }
    const ev = single();
    if (!ev) { curDur = d; updateUI(); return; }
    curDur = d;
    if (d === 32) curDots = 0;
    edit(() => {
      const dots = d === 32 ? 0 : ev.e.dots;
      M.writeAt(score, sel.s, ev.start, ev.e, M.ticksOf(d, dots), { dur: d, dots });
    });
  }
  function toggleDot() {
    if (inputMode || !single()) { curDots = curDots ? 0 : (curDur === 32 ? 0 : 1); updateUI(); return; }
    const ev = single();
    if (ev.e.dur === 32) return setMsg('32nd notes cannot be dotted');
    edit(() => {
      const dots = ev.e.dots ? 0 : 1;
      M.writeAt(score, sel.s, ev.start, ev.e, M.ticksOf(ev.e.dur, dots), { dur: ev.e.dur, dots });
    });
  }
  function enterRest() {
    if (inputMode) return edit(() => writeAtCaret({ rest: true, notes: [] }, curTicks()));
    deleteSelection();
  }
  function setAccidental(alt) {
    if (inputMode) {
      pendingAlt = pendingAlt === alt ? null : alt;
      updateUI();
      return;
    }
    const ev = single();
    if (!ev || ev.e.rest) return setMsg('Select a note first');
    edit(() => {
      const targets = sel.note >= 0 ? [ev.e.notes[sel.note]] : ev.e.notes;
      for (const n of targets) n.alt = n.alt === alt && alt !== 0 ? 0 : alt;
      preview(targets);
    });
  }
  function tie() {
    const ev = single() || (inputMode && sel ? findEv(sel.s, sel.a) : null);
    if (!ev || ev.e.rest) return setMsg('Select a note to tie');
    if (inputMode) { // continue the note with a tied copy at the caret
      edit(() => {
        const tmpl = noteTmpl(ev.e.notes);
        tmpl.notes.forEach((n) => { n.tied = true; });
        writeAtCaret(tmpl, curTicks());
      });
      return;
    }
    const list = events(sel.s);
    const next = list[list.findIndex((x) => x.start === ev.start) + 1];
    const matches = next && !next.e.rest && next.e.notes.filter((n) => ev.e.notes.some((m) => M.midiOf(m) === M.midiOf(n)));
    if (!matches || !matches.length) return setMsg('A tie needs the same pitch on the next note');
    edit(() => {
      const on = !matches.every((n) => n.tied);
      matches.forEach((n) => { n.tied = on || undefined; if (!on) delete n.tied; });
    });
  }

  function transpose(steps, octave) {
    const ev = single();
    if (!ev || ev.e.rest) return;
    edit(() => {
      const targets = sel.note >= 0 ? [ev.e.notes[sel.note]] : ev.e.notes;
      for (const n of targets) {
        if (octave) n.oct += steps;
        else {
          const m = M.fromDiatonic(M.diatonic(n) + steps);
          n.step = m.step; n.oct = m.oct; n.alt = M.keyAlt(score.keyFifths, m.step);
        }
      }
      const keep = targets[0];
      sortNotes(ev.e.notes);
      if (sel.note >= 0) sel.note = ev.e.notes.indexOf(keep);
      preview(targets);
    });
  }

  function deleteSelection() {
    if (!sel) return;
    const ev = single();
    if (ev && !ev.e.rest && ev.e.notes.length > 1 && sel.note >= 0) {
      edit(() => { ev.e.notes.splice(sel.note, 1); sel.note = Math.min(sel.note, ev.e.notes.length - 1); });
      return;
    }
    const a = sel.a, end = selEnd();
    edit(() => {
      M.writeAt(score, sel.s, a, { rest: true, notes: [] }, end - a);
      sel = { s: sel.s, a, b: a, note: -1 };
    });
  }
  function backspaceInInput() {
    const prev = events(caret.s).filter((x) => x.start < caret.abs).pop();
    if (!prev) return;
    edit(() => {
      M.writeAt(score, caret.s, prev.start, { rest: true, notes: [] }, prev.ticks, { dur: prev.e.dur, dots: prev.e.dots });
      caret = { s: caret.s, abs: prev.start };
      const before = events(caret.s).filter((x) => x.start < prev.start).pop();
      sel = before ? { s: caret.s, a: before.start, b: before.start, note: -1 } : null;
    });
  }

  // ---------- clipboard / repeat ----------
  function copySel() {
    const l = selList();
    if (!l.length) return false;
    clipboard = l.map((x) => ({ tmpl: M.clone(x.e), ticks: x.ticks }));
    setMsg(`Copied ${l.length} item${l.length > 1 ? 's' : ''}`);
    return true;
  }
  function pasteAt(s, abs) {
    let at = abs, last = abs;
    for (const c of clipboard) {
      M.writeAt(score, s, at, c.tmpl, c.ticks, { dur: c.tmpl.dur, dots: c.tmpl.dots });
      last = at;
      at += c.ticks;
    }
    return { first: abs, last, end: at };
  }
  function paste() {
    if (!clipboard) return setMsg('Clipboard is empty');
    const target = inputMode ? caret : sel ? { s: sel.s, abs: sel.a } : null;
    if (!target) return setMsg('Select where to paste');
    edit(() => {
      const r = pasteAt(target.s, target.abs);
      sel = { s: target.s, a: r.first, b: r.last, note: -1 };
      if (inputMode) caret = { s: target.s, abs: r.end };
    });
  }
  function repeatSel() {
    if (!sel) return;
    const keep = clipboard;
    copySel();
    const at = inputMode ? caret.abs : selEnd();
    edit(() => {
      const r = pasteAt(sel.s, at);
      sel = { s: sel.s, a: r.first, b: r.last, note: -1 };
      if (inputMode) caret = { s: sel.s, abs: r.end };
    });
    clipboard = keep;
  }

  // ---------- bars ----------
  function addBarAtEnd() { edit(() => M.addBars(score, 1)); }
  function insertBarBefore() {
    const b = sel ? M.barAt(score, sel.a).bar : 0;
    if (b === 0 && score.pickup) return setMsg('Cannot insert before a pickup bar');
    edit(() => {
      const len = M.barLen(score, Math.max(b, score.pickup ? 1 : 0));
      score.staves.forEach((st) => st.bars.splice(b, 0, M.restsFor(len)));
      if (sel) sel = { s: sel.s, a: M.barStart(score, b), b: M.barStart(score, b), note: -1 };
    });
  }
  function deleteBars() {
    if (!sel) return setMsg('Select something in the bar(s) to delete');
    const b0 = M.barAt(score, sel.a).bar, b1 = M.barAt(score, sel.b).bar;
    const n = score.staves[0].bars.length;
    if (b1 - b0 + 1 >= n) return setMsg('A score needs at least one bar');
    edit(() => {
      score.staves.forEach((st) => st.bars.splice(b0, b1 - b0 + 1));
      if (b0 === 0 && score.pickup) score.pickup = 0;
      const nb = Math.min(b0, score.staves[0].bars.length - 1);
      const at = M.barStart(score, nb);
      sel = { s: sel.s, a: at, b: at, note: -1 };
      if (caret) caret = { s: caret.s, abs: Math.min(caret.abs, total()) };
    });
  }

  // ---------- selection movement ----------
  function moveSel(dir, byBar, extend) {
    if (inputMode) {
      const list = events(caret.s);
      let at;
      if (byBar) {
        const b = M.barAt(score, caret.abs).bar;
        at = M.barStart(score, Math.max(0, Math.min(score.staves[0].bars.length, b + (dir > 0 ? 1 : (caret.abs === M.barStart(score, b) ? -1 : 0)))));
      } else if (dir > 0) {
        const cur = list.find((x) => x.start >= caret.abs);
        at = cur ? cur.start + cur.ticks : caret.abs;
      } else {
        const prev = list.filter((x) => x.start < caret.abs).pop();
        at = prev ? prev.start : 0;
      }
      caret = { s: caret.s, abs: Math.min(at, total()) };
      const before = list.filter((x) => x.start < caret.abs).pop();
      sel = before ? { s: caret.s, a: before.start, b: before.start, note: -1 } : null;
      render();
      return;
    }
    if (!sel) { selectAt(0, 0); return; }
    const list = events(sel.s);
    const head = extend ? (sel.head ?? sel.b) : (dir > 0 ? sel.b : sel.a);
    let i = list.findIndex((x) => x.start === head);
    if (byBar) {
      const b = M.barAt(score, head).bar + dir;
      const target = list.find((x) => x.bar === Math.max(0, Math.min(score.staves[0].bars.length - 1, b)));
      i = list.indexOf(target);
    } else i = Math.max(0, Math.min(list.length - 1, i + dir));
    const at = list[i].start;
    if (extend) {
      const anchor = sel.anchor ?? sel.a;
      sel = { s: sel.s, a: Math.min(anchor, at), b: Math.max(anchor, at), note: -1, anchor, head: at };
    } else sel = { s: sel.s, a: at, b: at, note: -1 };
    if (!extend && !list[i].e.rest) preview(list[i].e.notes, 0.25);
    render();
    scrollToSel();
  }
  function selectAt(s, abs) {
    const ev = findEv(s, abs);
    sel = { s, a: ev.start, b: ev.start, note: -1 };
    render();
  }
  function switchStaff(dir) {
    const s = Math.max(0, Math.min(1, (inputMode ? caret.s : sel ? sel.s : 0) + dir));
    if (inputMode) {
      caret = { s, abs: findEv(s, caret.abs).start };
      if (caret.abs > total()) caret.abs = total();
      const before = events(s).filter((x) => x.start < caret.abs).pop();
      sel = before ? { s, a: before.start, b: before.start, note: -1 } : null;
      render();
    } else if (sel) selectAt(s, sel.a);
  }
  function chordNav(dir) {
    const ev = single();
    if (!ev || ev.e.rest) return;
    const n = ev.e.notes.length;
    sel.note = sel.note < 0 ? (dir > 0 ? 0 : n - 1) : (sel.note + dir + n) % n;
    preview([ev.e.notes[sel.note]], 0.3);
    render();
  }

  function setInputMode(on) {
    inputMode = on;
    if (on) {
      const s = sel ? sel.s : 0;
      const at = sel ? sel.a : 0;
      caret = { s, abs: at };
      const before = events(s).filter((x) => x.start < at).pop();
      sel = before ? { s, a: before.start, b: before.start, note: -1 } : null;
    } else {
      caret = null;
      pendingAlt = null;
      $('ghost').hidden = true;
    }
    render();
  }

  // ---------- rendering ----------
  function evWidth(ev) {
    let w = { 1: 46, 2: 38, 4: 31, 8: 27, 16: 24, 32: 22 }[ev.dur];
    if (ev.dots) w += 8;
    if (!ev.rest && ev.notes.some((n) => n.alt !== M.keyAlt(score.keyFifths, n.step))) w += 12;
    if (!ev.rest && ev.notes.length > 1) w += 4;
    return w;
  }
  function makeNote(ev, clef, fullBarRest) {
    let n;
    if (ev.rest) {
      n = new VF.StaveNote({
        keys: [clef === 'bass' ? 'd/3' : 'b/4'],
        duration: fullBarRest ? 'wr' : ev.dur + 'd'.repeat(ev.dots) + 'r',
        clef,
      });
      if (fullBarRest) n.setCenterAlignment(true);
    } else {
      n = new VF.StaveNote({
        keys: ev.notes.map((p) => `${p.step.toLowerCase()}${M.altStr(p.alt)}/${p.oct}`),
        duration: String(ev.dur) + 'd'.repeat(ev.dots),
        clef,
        auto_stem: true,
      });
    }
    if (ev.dots && !fullBarRest) VF.Dot.buildAndAttach([n], { all: true });
    return n;
  }

  function layoutSystems(usable) {
    const nb = score.staves[0].bars.length;
    const fifths = Math.abs(score.keyFifths);
    const head = (firstSystem) => 34 + 10 * fifths + (firstSystem ? 28 : 0) + 14;
    const minW = [];
    for (let b = 0; b < nb; b++) {
      let m = 0;
      for (const st of score.staves) {
        const bar = st.bars[b];
        const w = bar.length === 1 && bar[0].rest ? 70 : bar.reduce((a, e) => a + evWidth(e), 0);
        m = Math.max(m, w);
      }
      minW.push(m + 26);
    }
    const systems = [];
    let cur = null;
    for (let b = 0; b < nb; b++) {
      if (cur && cur.bars.length && cur.width + minW[b] > usable) { systems.push(cur); cur = null; }
      if (!cur) cur = { bars: [], width: head(systems.length === 0), head: head(systems.length === 0) };
      cur.bars.push(b);
      cur.width += minW[b];
    }
    if (cur) systems.push(cur);
    systems.forEach((sys, i) => {
      const last = i === systems.length - 1;
      const stretch = !last || sys.width > usable * 0.62;
      const free = stretch ? usable - sys.width : 0;
      const sum = sys.bars.reduce((a, b) => a + minW[b], 0);
      sys.widths = sys.bars.map((b, k) => minW[b] + free * (minW[b] / sum) + (k === 0 ? sys.head : 0));
    });
    return systems;
  }

  function render() {
    const host = $('vf');
    host.innerHTML = '';
    regions = [];
    timeline = [];
    const usable = PAGE_W - MARGIN_X * 2;
    const systems = layoutSystems(usable);
    const H = TOP + systems.length * SYS_H;
    const renderer = new VF.Renderer(host, VF.Renderer.Backends.SVG);
    renderer.resize(PAGE_W, H);
    const ctx = renderer.getContext();
    const svg = host.querySelector('svg');
    svg.setAttribute('viewBox', `0 0 ${PAGE_W} ${H}`);
    svg.setAttribute('width', PAGE_W * zoom);
    svg.setAttribute('height', H * zoom);
    svg.style.width = PAGE_W * zoom + 'px';
    svg.style.height = H * zoom + 'px';
    $('paper').style.width = PAGE_W * zoom + 'px';

    const nb = score.staves[0].bars.length;
    const keyName = M.keyName(score.keyFifths);
    const timeSig = `${score.timeNum}/${score.timeDen}`;
    const beamGroups = VF.Beam.getDefaultBeamGroups(timeSig);
    const vfMap = new Map(); // `${s}:${abs}` -> { vf, si }
    const selSet = new Set(selList().map((x) => x.start));
    const selS = sel ? sel.s : -1;

    systems.forEach((sys, si) => {
      const y = TOP + si * SYS_H;
      let x = MARGIN_X;
      sys.bars.forEach((b, k) => {
        const w = sys.widths[k];
        const first = k === 0;
        const staves = score.staves.map((st, s) => {
          const stave = new VF.Stave(x, y + s * STAVE_GAP, w);
          if (first) {
            stave.addClef(st.clef === 'F4' ? 'bass' : 'treble');
            if (score.keyFifths) stave.addKeySignature(keyName);
            if (si === 0) stave.addTimeSignature(timeSig);
          }
          if (b === nb - 1) stave.setEndBarType(VF.Barline.type.END);
          return stave;
        });
        if (first && si > 0) staves[0].setMeasure(score.pickup ? b : b + 1);
        const nsx = Math.max(...staves.map((st) => st.getNoteStartX()));
        staves.forEach((st) => { st.setNoteStartX(nsx); st.setContext(ctx).draw(); });
        if (first) {
          new VF.StaveConnector(staves[0], staves[1]).setType(VF.StaveConnector.type.BRACE).setContext(ctx).draw();
          new VF.StaveConnector(staves[0], staves[1]).setType(VF.StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw();
        }
        new VF.StaveConnector(staves[0], staves[1])
          .setType(b === nb - 1 ? VF.StaveConnector.type.BOLD_DOUBLE_RIGHT : VF.StaveConnector.type.SINGLE_RIGHT)
          .setContext(ctx).draw();

        const barStart = M.barStart(score, b);
        const voices = [], beams = [], recs = [];
        staves.forEach((stave, s) => {
          const bar = score.staves[s].bars[b];
          const clef = score.staves[s].clef === 'F4' ? 'bass' : 'treble';
          const full = bar.length === 1 && bar[0].rest;
          let t = barStart;
          const evRecs = [];
          const notes = bar.map((ev) => {
            const n = makeNote(ev, clef, full);
            n.setStave(stave);
            if (s === selS && selSet.has(t)) {
              if (!ev.rest && sel.a === sel.b && sel.note >= 0 && ev.notes.length > 1) n.setKeyStyle(sel.note, SEL);
              else n.setStyle(SEL);
            }
            evRecs.push({ abs: t, ev, vf: n });
            t += M.evTicks(ev);
            return n;
          });
          const voice = new VF.Voice({ num_beats: M.barLen(score, b) / 60, beat_value: 32 }).setMode(VF.Voice.Mode.SOFT);
          voice.addTickables(notes);
          VF.Accidental.applyAccidentals([voice], keyName);
          voices.push(voice);
          beams.push(...VF.Beam.generateBeams(notes, { groups: beamGroups }));
          recs.push(evRecs);
        });
        const fmtW = Math.max(20, staves[0].getNoteEndX() - nsx - 12);
        new VF.Formatter().joinVoices([voices[0]]).joinVoices([voices[1]]).format(voices, fmtW);
        voices.forEach((v, s) => v.draw(ctx, staves[s]));
        beams.forEach((bm) => bm.setContext(ctx).draw());

        staves.forEach((stave, s) => {
          const top = stave.getYForLine(0), bot = stave.getYForLine(4);
          const evs = recs[s].map((r) => ({ abs: r.abs, ev: r.ev, vf: r.vf, x: r.vf.getAbsoluteX() }));
          regions.push({ s, b, si, x0: x, x1: x + w, nsx, top, bot, evs, sysTop: staves[0].getYForLine(0), sysBot: staves[1].getYForLine(4) });
          evs.forEach((e) => {
            vfMap.set(`${s}:${e.abs}`, { vf: e.vf, si });
            timeline.push({ abs: e.abs, x: e.x, si, sysTop: staves[0].getYForLine(0), sysBot: staves[1].getYForLine(4) });
          });
        });
        x += w;
      });
    });

    // ties (split into two halves across a system break)
    score.staves.forEach((_, s) => {
      const list = events(s);
      list.forEach((cur, i) => {
        if (i === 0 || cur.e.rest) return;
        const prev = list[i - 1];
        if (prev.e.rest) return;
        cur.e.notes.forEach((n, j) => {
          if (!n.tied) return;
          const pi = prev.e.notes.findIndex((m) => M.midiOf(m) === M.midiOf(n));
          if (pi < 0) return;
          const A = vfMap.get(`${s}:${prev.start}`), B = vfMap.get(`${s}:${cur.start}`);
          if (!A || !B) return;
          const pIdx = pi, cIdx = j; // notes are kept sorted low→high, matching VexFlow's key order
          if (A.si === B.si) {
            new VF.StaveTie({ first_note: A.vf, last_note: B.vf, first_indices: [pIdx], last_indices: [cIdx] }).setContext(ctx).draw();
          } else {
            new VF.StaveTie({ first_note: A.vf, last_note: null, first_indices: [pIdx], last_indices: [pIdx] }).setContext(ctx).draw();
            new VF.StaveTie({ first_note: null, last_note: B.vf, first_indices: [cIdx], last_indices: [cIdx] }).setContext(ctx).draw();
          }
        });
      });
    });
    timeline.sort((a, b) => a.abs - b.abs || a.x - b.x);

    $('paper').classList.toggle('input-mode', inputMode);
    drawCaret();
    updateUI();
  }

  function drawCaret() {
    const c = $('caret');
    if (!inputMode || !caret) { c.hidden = true; return; }
    const r = regionForAbs(caret.s, caret.abs);
    if (!r) { c.hidden = true; return; }
    const ev = r.evs.find((e) => e.abs === caret.abs);
    const x = ev ? ev.x - 7 : r.x1 - 6;
    c.style.left = x * zoom + 'px';
    c.style.top = (r.top - 14) * zoom + 'px';
    c.style.height = (r.bot - r.top + 28) * zoom + 'px';
    c.hidden = false;
  }
  function regionForAbs(s, abs) {
    const rs = regions.filter((r) => r.s === s);
    return rs.find((r) => r.evs.some((e) => e.abs === abs))
      || rs.find((r) => r.evs.length && abs >= r.evs[0].abs && abs < M.barStart(score, r.b) + M.barLen(score, r.b))
      || rs[rs.length - 1];
  }
  function scrollToSel() {
    if (!sel) return;
    const r = regionForAbs(sel.s, sel.a);
    if (!r) return;
    const desk = $('desk');
    const host = $('score-host');
    const y = host.offsetTop + $('paper').offsetTop + r.top * zoom;
    if (y < desk.scrollTop + 40 || y > desk.scrollTop + desk.clientHeight - 160) desk.scrollTo({ top: y - 120, behavior: 'smooth' });
  }

  // ---------- UI state ----------
  function updateUI() {
    document.querySelectorAll('.kp-grid [data-act="dur"]').forEach((b) => b.classList.toggle('on', +b.dataset.v === curDur));
    document.querySelector('.kp-grid [data-act="dot"]').classList.toggle('on', !!curDots);
    document.querySelectorAll('.kp-grid [data-act="alt"]').forEach((b) => b.classList.toggle('on', inputMode && pendingAlt === +b.dataset.v));
    $('btn-input').classList.toggle('on', inputMode);
    $('st-mode').textContent = inputMode ? 'Note input' : 'Normal';
    $('st-mode').classList.toggle('input', inputMode);
    const where = inputMode ? caret : sel ? { s: sel.s, abs: sel.a } : null;
    if (where) {
      const { bar, tick } = M.barAt(score, Math.min(where.abs, total() - 1));
      const beatTicks = M.WHOLE / score.timeDen;
      const num = score.pickup ? bar : bar + 1;
      const beat = +(tick / beatTicks + 1).toFixed(2);
      $('st-pos').textContent = `Bar ${num}, beat ${beat} · ${isTreble(where.s) ? 'Treble' : 'Bass'} staff`;
    } else $('st-pos').textContent = 'Nothing selected';
    const ev = single();
    if (ev) {
      const what = ev.e.rest ? 'Rest' : ev.e.notes.map(M.pitchName).join(' + ');
      $('st-sel').textContent = `${what} · ${DUR_NAMES[ev.e.dur]}${ev.e.dots ? ' (dotted)' : ''}`;
    } else if (sel) $('st-sel').textContent = `${selList().length} items selected`;
    else $('st-sel').textContent = '';
    if (inputMode) $('st-sel').textContent = `Next: ${curDots ? 'dotted ' : ''}${DUR_NAMES[curDur].toLowerCase()}${pendingAlt !== null ? ' ' + { '-1': '♭', 0: '♮', 1: '♯' }[pendingAlt] : ''}` + ($('st-sel').textContent ? ' · last: ' + $('st-sel').textContent : '');
    $('st-score').textContent = `${M.keyName(score.keyFifths)} major · ${score.timeNum}/${score.timeDen} · ♩=${score.tempo} · ${score.staves[0].bars.length} bars`;
    $('btn-undo').disabled = !undoStack.length;
    $('btn-redo').disabled = !redoStack.length;
    $('btn-paste').disabled = !clipboard;
    $('doc-name').textContent = fileName || 'Untitled (not saved yet)';
    const link = $('to-player');
    link.href = fileName ? '/?score=' + encodeURIComponent(fileName) : '/';
  }
  function syncScoreFields() {
    $('title').value = score.title;
    $('subtitle').value = score.subtitle;
    $('tempo').value = score.tempo;
    $('key-select').value = score.keyFifths;
    $('time-select').value = `${score.timeNum}/${score.timeDen}`;
    document.title = (score.title || 'Untitled') + ' — Score Editor';
  }

  // ---------- mouse ----------
  function hostPoint(e) {
    const r = $('score-host').getBoundingClientRect();
    return { x: (e.clientX - r.left) / zoom, y: (e.clientY - r.top) / zoom };
  }
  function regionAt(x, y) {
    return regions.find((r) => {
      if (x < r.x0 || x > r.x1) return false;
      const mid = (r.sysTop + STAVE_GAP / 2 + r.sysBot - STAVE_GAP / 2) / 2 + 20;
      const yMin = r.s === 0 ? r.top - 70 : mid;
      const yMax = r.s === 0 ? mid : r.bot + 70;
      return y >= yMin && y < yMax;
    });
  }
  function eventNear(r, x) {
    let best = r.evs[0], bd = Infinity;
    for (const e of r.evs) {
      const d = Math.abs(e.x + 6 - x);
      if (d < bd) { bd = d; best = e; }
    }
    return best;
  }
  function pitchAt(r, y) {
    const half = (r.bot - r.top) / 8;
    const steps = Math.round((y - r.top) / half);
    const topD = score.staves[r.s].clef === 'F4' ? 26 : 38; // A3 / F5
    const d = Math.max(7, Math.min(62, topD - steps));
    return { d, y: r.top + (topD - d) * half };
  }

  function onMouseDown(e) {
    if (e.button !== 0) return;
    const p = hostPoint(e);
    const r = regionAt(p.x, p.y);
    if (!r || !r.evs.length) { if (!inputMode) { sel = null; render(); } return; }
    const near = eventNear(r, p.x);
    if (inputMode) {
      const { d } = pitchAt(r, p.y);
      const step = M.STEPS[d % 7];
      const n = M.fromDiatonic(d, pendingAlt ?? M.keyAlt(score.keyFifths, step));
      pendingAlt = null;
      edit(() => {
        if (e.shiftKey && !near.ev.rest) {
          const ev = findEv(r.s, near.abs);
          if (!ev.e.notes.some((x) => M.midiOf(x) === M.midiOf(n))) ev.e.notes.push(n);
          sortNotes(ev.e.notes);
          sel = { s: r.s, a: ev.start, b: ev.start, note: ev.e.notes.indexOf(n) };
          caret = { s: r.s, abs: ev.start + ev.ticks };
        } else {
          caret = { s: r.s, abs: near.abs };
          writeAtCaret(noteTmpl([n]), curTicks());
        }
      });
      preview([n]);
      return;
    }
    if (e.shiftKey && sel && sel.s === r.s) {
      const anchor = sel.anchor ?? sel.a;
      sel = { s: r.s, a: Math.min(anchor, near.abs), b: Math.max(anchor, near.abs), note: -1, anchor, head: near.abs };
    } else {
      let note = -1;
      if (!near.ev.rest && near.ev.notes.length > 1) {
        const ys = near.vf.getYs();
        let bd = Infinity;
        ys.forEach((yy, i) => { if (Math.abs(yy - p.y) < bd) { bd = Math.abs(yy - p.y); note = i; } });
        if (bd > 12) note = -1;
      }
      sel = { s: r.s, a: near.abs, b: near.abs, note };
      if (!near.ev.rest) preview(note >= 0 ? [near.ev.notes[note]] : near.ev.notes, 0.3);
    }
    render();
  }
  function onMouseMove(e) {
    const g = $('ghost');
    if (!inputMode) { g.hidden = true; return; }
    const p = hostPoint(e);
    const r = regionAt(p.x, p.y);
    if (!r || !r.evs.length) { g.hidden = true; return; }
    const near = eventNear(r, p.x);
    const { d, y } = pitchAt(r, p.y);
    const n = M.fromDiatonic(d, pendingAlt ?? M.keyAlt(score.keyFifths, M.STEPS[d % 7]));
    g.style.left = (near.x + 1) * zoom + 'px';
    g.style.top = y * zoom + 'px';
    g.dataset.name = M.pitchName(n);
    g.hidden = false;
  }

  // ---------- audio ----------
  let audio = null, master = null, voicesOn = [], playState = null;
  function ensureAudio() {
    if (!audio) {
      audio = new (window.AudioContext || window.webkitAudioContext)();
      const comp = audio.createDynamicsCompressor();
      master = audio.createGain();
      master.gain.value = 0.6;
      master.connect(comp).connect(audio.destination);
    }
    if (audio.state === 'suspended') audio.resume();
  }
  function tone(midi, when, len, vel = 0.8) {
    const f = 440 * 2 ** ((midi - 69) / 12);
    const o1 = audio.createOscillator(), o2 = audio.createOscillator(), o3 = audio.createOscillator();
    o1.type = 'triangle'; o1.frequency.value = f;
    o2.type = 'sine'; o2.frequency.value = f * 2;
    o3.type = 'sine'; o3.frequency.value = f * 3.01;
    const g = audio.createGain(), g2 = audio.createGain(), g3 = audio.createGain();
    g2.gain.value = 0.35; g3.gain.value = 0.12;
    const lp = audio.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(9000, 600 + f * 5);
    o1.connect(g); o2.connect(g2).connect(g); o3.connect(g3).connect(g);
    g.connect(lp).connect(master);
    const peak = 0.22 * vel * (midi < 48 ? 1.2 : 1);
    const end = when + Math.max(0.08, len);
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(peak, when + 0.006);
    g.gain.setTargetAtTime(peak * 0.12, when + 0.006, 0.9);
    g.gain.setTargetAtTime(0, end, 0.07);
    const stopAt = end + 0.6;
    [o1, o2, o3].forEach((o) => { o.start(when); o.stop(stopAt); });
    const v = { o: [o1, o2, o3], g };
    voicesOn.push(v);
    o1.onended = () => { voicesOn = voicesOn.filter((x) => x !== v); };
  }
  function preview(notes, len = 0.45) {
    try {
      ensureAudio();
      const t = audio.currentTime + 0.01;
      notes.forEach((n) => tone(M.midiOf(n), t, len, 0.7));
    } catch { /* audio unavailable */ }
  }
  function schedule(from) {
    const out = [];
    score.staves.forEach((_, s) => {
      const list = events(s);
      list.forEach((x, i) => {
        if (x.e.rest || x.start < from) return;
        x.e.notes.forEach((n) => {
          const midi = M.midiOf(n);
          const prev = list[i - 1];
          if (n.tied && prev && !prev.e.rest && prev.e.notes.some((m) => M.midiOf(m) === midi) && prev.start >= from) return;
          let len = x.ticks;
          for (let j = i + 1; j < list.length; j++) {
            const nx = list[j];
            if (nx.e.rest || !nx.e.notes.some((m) => m.tied && M.midiOf(m) === midi)) break;
            len += nx.ticks;
          }
          out.push({ midi, start: x.start, len });
        });
      });
    });
    return out;
  }
  function play(from) {
    ensureAudio();
    stop();
    const spt = 60 / (480 * score.tempo);
    const t0 = audio.currentTime + 0.1;
    for (const n of schedule(from)) tone(n.midi, t0 + (n.start - from) * spt, n.len * spt * 0.97);
    playState = { t0, from, spt };
    $('play-ico').textContent = '■';
    $('playhead').hidden = false;
    const step = () => {
      if (!playState) return;
      const tick = (audio.currentTime - playState.t0) / playState.spt + playState.from;
      if (tick >= total()) { stop(); return; }
      movePlayhead(Math.max(from, tick));
      playState.raf = requestAnimationFrame(step);
    };
    step();
  }
  function stop() {
    if (playState?.raf) cancelAnimationFrame(playState.raf);
    playState = null;
    const now = audio ? audio.currentTime : 0;
    voicesOn.forEach((v) => {
      try {
        v.g.gain.cancelScheduledValues(now);
        v.g.gain.setTargetAtTime(0, now, 0.03);
        v.o.forEach((o) => o.stop(now + 0.15));
      } catch { /* already stopped */ }
    });
    voicesOn = [];
    $('play-ico').textContent = '▶';
    $('playhead').hidden = true;
  }
  let lastPlayheadSys = -1;
  function movePlayhead(tick) {
    let cur = timeline[0];
    for (const t of timeline) { if (t.abs <= tick) cur = t; else break; }
    if (!cur) return;
    const ph = $('playhead');
    ph.style.left = (cur.x - 4) * zoom + 'px';
    ph.style.top = (cur.sysTop - 16) * zoom + 'px';
    ph.style.height = (cur.sysBot - cur.sysTop + 32) * zoom + 'px';
    if (cur.si !== lastPlayheadSys) {
      lastPlayheadSys = cur.si;
      const desk = $('desk');
      const y = $('paper').offsetTop + $('score-host').offsetTop + cur.sysTop * zoom;
      if (y < desk.scrollTop || y > desk.scrollTop + desk.clientHeight - SYS_H * zoom) desk.scrollTo({ top: y - 60, behavior: 'smooth' });
    }
  }
  const togglePlay = (fromSel) => {
    if (playState) return stop();
    lastPlayheadSys = -1;
    play(fromSel && sel ? sel.a : inputMode && caret && fromSel ? caret.abs : 0);
  };

  // ---------- files ----------
  function safeName(name) {
    let n = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w .()\-]/g, '').trim();
    if (!n) n = 'Untitled';
    if (!/\.atex$/i.test(n)) n += '.atex';
    return n;
  }
  async function refreshLibrary() {
    try { library = await (await fetch('/api/scores')).json(); } catch { library = []; }
    return library;
  }
  async function loadFromLibrary(name) {
    try {
      const res = await fetch('/scores/' + encodeURIComponent(name));
      if (!res.ok) throw new Error('File not found');
      const parsed = M.parseAtex(await res.text());
      stop();
      score = parsed;
      fileName = name;
      sel = null; caret = null; inputMode = false;
      undoStack = []; redoStack = [];
      markDirty(false);
      syncScoreFields();
      history.replaceState(null, '', '/editor.html?score=' + encodeURIComponent(name));
      render();
      $('desk').scrollTop = 0;
      return true;
    } catch (err) {
      toast(`Can't open "${name}": ${err.message}`, 4000);
      return false;
    }
  }
  async function save(asNew) {
    let name = fileName;
    if (asNew || !name) {
      const suggestion = (score.title || 'Untitled') + ' (Piano)';
      const answer = prompt('Save to library as:', asNew && fileName ? fileName.replace(/\.atex$/i, '') + ' copy' : suggestion);
      if (!answer) return false;
      name = safeName(answer);
      await refreshLibrary();
      if (name !== fileName && library.some((f) => f.name === name) && !confirm(`"${name}" already exists. Replace it?`)) return false;
    }
    try {
      const res = await fetch('/api/scores/' + encodeURIComponent(name), { method: 'PUT', body: M.serializeAtex(score) });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || res.statusText);
      fileName = out.name || name;
      markDirty(false);
      history.replaceState(null, '', '/editor.html?score=' + encodeURIComponent(fileName));
      toast(`Saved “${fileName}”`);
      updateUI();
      return true;
    } catch (err) {
      toast('Save failed: ' + err.message, 4000);
      return false;
    }
  }
  function confirmDiscard() {
    return !dirty || confirm('You have unsaved changes. Discard them?');
  }

  async function openDialog() {
    if (!confirmDiscard()) return;
    await refreshLibrary();
    const list = $('open-list');
    const filter = $('open-filter');
    const draw = () => {
      const q = filter.value.toLowerCase();
      list.innerHTML = '';
      library.filter((f) => f.name.toLowerCase().includes(q)).forEach((f) => {
        const li = document.createElement('li');
        const editable = /\.atex$/i.test(f.name);
        li.innerHTML = `<span></span><small>${editable ? '' : 'player only'}</small>`;
        li.firstChild.textContent = f.name.replace(/\.atex$/i, '');
        if (!editable) li.classList.add('disabled');
        else li.onclick = async () => { if (await loadFromLibrary(f.name)) $('dlg-open').close(); };
        list.appendChild(li);
      });
    };
    filter.value = '';
    filter.oninput = draw;
    draw();
    $('dlg-open').showModal();
    filter.focus();
  }
  function newDialog() {
    if (!confirmDiscard()) return;
    const dlg = $('dlg-new');
    dlg.returnValue = '';
    dlg.showModal();
    dlg.onclose = () => {
      if (dlg.returnValue !== 'ok') return;
      const f = new FormData(dlg.querySelector('form'));
      const [num, den] = String(f.get('time')).split('/').map(Number);
      const beatTicks = M.WHOLE / den;
      const pickupBeats = Math.max(0, Math.min(num - 1, +f.get('pickup') || 0));
      stop();
      score = M.newScore({
        title: f.get('title') || 'Untitled',
        subtitle: f.get('subtitle') || '',
        keyFifths: +f.get('key'),
        timeNum: num, timeDen: den,
        tempo: Math.max(20, Math.min(300, +f.get('tempo') || 100)),
        bars: Math.max(1, Math.min(500, +f.get('bars') || 16)) + (pickupBeats ? 1 : 0),
        pickup: pickupBeats * beatTicks,
      });
      fileName = null;
      undoStack = []; redoStack = [];
      sel = null; caret = null;
      markDirty(true);
      syncScoreFields();
      history.replaceState(null, '', '/editor.html');
      setInputMode(true);
      toast('New score — type A–G to enter notes');
    };
  }

  // ---------- keyboard ----------
  function onKey(e) {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || document.querySelector('dialog[open]')) {
      if (e.key === 'Enter' && tag === 'INPUT' && e.target.closest('.paper')) e.target.blur();
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const code = e.code;
    const digit = /^(Digit|Numpad)(\d)$/.exec(code);
    let handled = true;

    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) undo();
      else if ((k === 'z' && e.shiftKey) || k === 'y') redo();
      else if (k === 's') save(e.shiftKey);
      else if (k === 'o') openDialog();
      else if (k === 'c') copySel();
      else if (k === 'x') { if (copySel()) deleteSelection(); }
      else if (k === 'v') paste();
      else if (k === 'b') e.shiftKey ? insertBarBefore() : addBarAtEnd();
      else if (k === '=' || k === '+') setZoom(zoom + 0.1);
      else if (k === '-') setZoom(zoom - 0.1);
      else if (k === '0') setZoom(1);
      else if (e.key === 'ArrowUp') transpose(1, true);
      else if (e.key === 'ArrowDown') transpose(-1, true);
      else if (e.key === 'ArrowLeft') moveSel(-1, true, e.shiftKey);
      else if (e.key === 'ArrowRight') moveSel(1, true, e.shiftKey);
      else if (e.key === 'Backspace' || e.key === 'Delete') deleteBars();
      else handled = false;
    } else if (mod && e.altKey) {
      if (e.key === 'ArrowUp') switchStaff(-1);
      else if (e.key === 'ArrowDown') switchStaff(1);
      else handled = false;
    } else if (e.altKey) {
      if (e.key === 'ArrowUp') chordNav(1);
      else if (e.key === 'ArrowDown') chordNav(-1);
      else if (digit && +digit[2] >= 2 && +digit[2] <= 8) addInterval(+digit[2]);
      else handled = false;
    } else if (/^[a-g]$/i.test(e.key)) {
      typeLetter(e.key.toUpperCase(), e.shiftKey);
    } else if (digit) {
      const d = +digit[2];
      if (DUR_KEYS[d]) setDuration(DUR_KEYS[d]);
      else if (d === 0) enterRest();
      else if (d === 8) setAccidental(0);
      else if (d === 9) setAccidental(1);
      else handled = false;
    } else {
      switch (e.key) {
        case '-': case '_': setAccidental(-1); break;
        case '.': case ',': toggleDot(); break;
        case 'Enter': tie(); break;
        case 'n': case 'N': setInputMode(!inputMode); break;
        case 'r': case 'R': repeatSel(); break;
        case 'p': case 'P': togglePlay(true); break;
        case ' ': togglePlay(true); break;
        case 'Escape':
          if (playState) stop();
          else if (inputMode) setInputMode(false);
          else { sel = null; render(); }
          break;
        case 'ArrowUp': transpose(1, false); break;
        case 'ArrowDown': transpose(-1, false); break;
        case 'ArrowLeft': moveSel(-1, false, e.shiftKey); break;
        case 'ArrowRight': moveSel(1, false, e.shiftKey); break;
        case 'Backspace': inputMode ? backspaceInInput() : deleteSelection(); break;
        case 'Delete': deleteSelection(); break;
        case 'Home': $('desk').scrollTo({ top: 0, behavior: 'smooth' }); if (!inputMode) selectAt(sel ? sel.s : 0, 0); break;
        case '?': $('dlg-help').showModal(); break;
        default: handled = false;
      }
    }
    if (handled) e.preventDefault();
  }

  // ---------- wiring ----------
  function setZoom(z) {
    zoom = Math.max(0.5, Math.min(2, Math.round(z * 10) / 10));
    $('zoom-val').textContent = Math.round(zoom * 100) + '%';
    try { localStorage.setItem('editor-zoom', zoom); } catch { /* storage off */ }
    render();
  }

  function initKeySelects() {
    const minors = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];
    for (const id of ['key-select', 'new-key']) {
      const sel_ = $(id);
      for (let f = -7; f <= 7; f++) {
        const o = document.createElement('option');
        o.value = f;
        o.textContent = `${M.keyName(f)} major / ${minors[f + 7]} minor`;
        if (f === 0) o.selected = true;
        sel_.appendChild(o);
      }
    }
  }

  // Keypad glyphs drawn as SVG (system fonts often lack the Unicode music symbols).
  function keypadIcons() {
    const svg = (body, w = 22) => `<svg viewBox="0 0 ${w} 30" width="${w}" height="30" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">${body}</svg>`;
    const head = (filled) => `<ellipse cx="8" cy="24" rx="5" ry="3.5" transform="rotate(-22 8 24)" fill="${filled ? 'currentColor' : 'none'}"/>`;
    const note = (flags, filled = true) => svg(head(filled) + '<line x1="12.6" y1="23" x2="12.6" y2="3"/>'
      + Array.from({ length: flags }, (_, i) => `<path d="M12.6 ${3 + i * 5} c0.5 4 6.5 5 4.6 11"/>`).join(''));
    const icons = {
      32: note(3), 16: note(2), 8: note(1), 4: note(0), 2: note(0, false),
      1: svg('<ellipse cx="11" cy="17" rx="6.5" ry="4.2" transform="rotate(-25 11 17)" stroke-width="2.6"/>'),
      rest: svg('<path d="M8.5 3.5 l5.5 6.5 -4.5 5 5.5 6.5 c-3-1.5-6.5-.5-4 5" stroke-width="2.2" stroke-linejoin="round"/>'),
      dot: svg('<circle cx="11" cy="16" r="2.6" fill="currentColor" stroke="none"/>'),
      tie: svg('<path d="M3 13 q8 9 16 0" stroke-width="2"/>'),
    };
    document.querySelectorAll('.kp-grid button').forEach((b) => {
      const key = b.dataset.act === 'dur' ? b.dataset.v : b.dataset.act;
      if (icons[key]) b.querySelector('.g').innerHTML = icons[key];
    });
  }

  function makeKeypadDraggable() {
    const kp = $('keypad'), head = $('keypad-head');
    let drag = null;
    head.addEventListener('pointerdown', (e) => {
      drag = { dx: e.clientX - kp.offsetLeft, dy: e.clientY - kp.offsetTop };
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener('pointermove', (e) => {
      if (!drag) return;
      kp.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      kp.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      kp.style.right = 'auto';
    });
    head.addEventListener('pointerup', () => { drag = null; });
  }

  function wire() {
    document.addEventListener('keydown', onKey);
    $('score-host').addEventListener('mousedown', onMouseDown);
    $('score-host').addEventListener('mousemove', onMouseMove);
    $('score-host').addEventListener('mouseleave', () => { $('ghost').hidden = true; });

    $('btn-new').onclick = newDialog;
    $('btn-open').onclick = openDialog;
    $('btn-save').onclick = () => save(false);
    $('btn-saveas').onclick = () => save(true);
    $('btn-undo').onclick = undo;
    $('btn-redo').onclick = redo;
    $('btn-copy').onclick = copySel;
    $('btn-paste').onclick = paste;
    $('btn-input').onclick = () => setInputMode(!inputMode);
    $('btn-addbar').onclick = addBarAtEnd;
    $('btn-insbar').onclick = insertBarBefore;
    $('btn-delbar').onclick = deleteBars;
    $('btn-play').onclick = () => togglePlay(true);
    $('btn-rewind').onclick = () => { stop(); sel = null; render(); $('desk').scrollTo({ top: 0, behavior: 'smooth' }); };
    $('btn-zoomin').onclick = () => setZoom(zoom + 0.1);
    $('btn-zoomout').onclick = () => setZoom(zoom - 0.1);
    $('btn-help').onclick = () => $('dlg-help').showModal();
    // ribbon buttons shouldn't keep focus (so keys keep going to the score)
    document.querySelectorAll('.tool, .keypad button').forEach((b) => b.addEventListener('mouseup', () => b.blur()));

    $('keypad').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const v = b.dataset.v;
      switch (b.dataset.act) {
        case 'dur': setDuration(+v); break;
        case 'dot': toggleDot(); break;
        case 'rest': enterRest(); break;
        case 'tie': tie(); break;
        case 'alt': setAccidental(+v); break;
        case 'pitch': typeLetter(v, e.shiftKey); break;
      }
    });

    $('title').addEventListener('input', () => { score.title = $('title').value; markDirty(); document.title = score.title + ' — Score Editor'; });
    $('subtitle').addEventListener('input', () => { score.subtitle = $('subtitle').value; markDirty(); });
    $('tempo').addEventListener('change', () => {
      const v = Math.max(20, Math.min(300, Math.round(+$('tempo').value) || score.tempo));
      edit(() => { score.tempo = v; });
      $('tempo').value = v;
    });
    $('key-select').addEventListener('change', () => edit(() => { score.keyFifths = +$('key-select').value; }));
    $('time-select').addEventListener('change', () => {
      const [num, den] = $('time-select').value.split('/').map(Number);
      edit(() => {
        const full = (num * M.WHOLE) / den;
        M.rebar(score, num, den, score.pickup && score.pickup < full ? score.pickup : 0);
        sel = null;
        if (caret) caret = { s: caret.s, abs: Math.min(caret.abs, total()) };
      });
    });
    $('to-player').addEventListener('click', async (e) => {
      if (!dirty && fileName) return;
      e.preventDefault();
      if (await save(false)) location.href = '/?score=' + encodeURIComponent(fileName);
    });
    window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
    window.addEventListener('resize', () => drawCaret());
    makeKeypadDraggable();
    keypadIcons();
  }

  // ---------- boot ----------
  initKeySelects();
  try { const z = +localStorage.getItem('editor-zoom'); if (z) zoom = z; } catch { /* storage off */ }
  $('zoom-val').textContent = Math.round(zoom * 100) + '%';
  wire();
  syncScoreFields();
  render();
  const wanted = new URLSearchParams(location.search).get('score');
  if (wanted) {
    const name = /\.\w+$/.test(wanted) ? wanted : wanted + '.atex';
    loadFromLibrary(name);
  }
  // expose for debugging in the console
  window.editor = { get score() { return score; }, render, M };
})();
