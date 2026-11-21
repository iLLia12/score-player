# Score Player

A local, browser-based sheet music / tab player (Soundslice-style), built on [alphaTab](https://alphatab.net).

```sh
npm install
npm start        # → http://localhost:3333
```

**Supported files:** Guitar Pro (`.gp`, `.gp3`–`.gp7`, `.gpx`), MusicXML (`.musicxml`, `.xml`, `.mxl`), Capella (`.cap`), alphaTex (`.atex`, `.tex`).

**Features:** notation + tab rendering, synthesized playback with a moving cursor and auto-scroll, click-to-seek, drag-select a passage to play/loop it, speed 25–200%, metronome, count-in, per-track show/mute/solo, page/horizontal layout, zoom.

**Piano fingering:** click **🖐 Fingering** (or press `F`) to show suggested finger numbers (1 = thumb … 5 = little finger) above the notes — blue for the right hand (treble staff), green for the left (bass staff). Fingering stored in the file (e.g. MusicXML) is used as-is; everything else is computed by `public/fingering.js`, a dynamic-programming optimizer based on Parncutt's ergonomic fingering model (hand spans, thumb crossings, black keys, hand shifts). The setting is remembered between visits.

**Piano sound:** piano parts play through a sampled concert grand — the [YDP Grand Piano](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) SoundFont (Yamaha Disklavier Pro, FreePats project, [CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/)), stored in `soundfonts/` (118 MB). It loads in the background on top of alphaTab's small General MIDI SoundFont, which still provides the other instruments and the metronome. Switch between *Concert grand* and *Basic (GM)* in the sidebar's **Sound** section. If the file is missing, run `npm run fetch-piano`.

**URL options:** `?score=Minuet%20in%20G%20(Piano)&fingering=1` opens a specific score with fingering on.

Put scores in `scores/` (or drop them onto the page and click **Save to library**). The sidebar lists your **recently opened** scores; click the folder icon next to it (or press `O`) to browse and search the whole library.

## Score editor

Click **✎ Editor** in the player (or open `/editor.html`) to write and edit piano scores. Notation is drawn with [VexFlow](https://www.vexflow.com) (MIT), and scores are saved to `scores/` as `.atex`, so they open straight back in the player.

The editor is keyboard-driven, in the style of desktop notation programs:

- **N** starts note input. **A–G** enter notes, landing in the octave nearest the previous note.
- **2–7** pick the note value (32nd up to whole), **.** adds a dot, **0** enters a rest.
- **8 / 9 / −** set natural, sharp or flat. **Enter** adds a tie.
- **Shift+A–G** or **Alt+2–8** build chords. **↑/↓** move a note by a step, **Ctrl/⌘+↑/↓** by an octave.
- **Ctrl/⌘+Alt+↑/↓** switch between the treble and bass staves.
- **R** repeats the selection. **Ctrl/⌘+C / X / V** copy, cut and paste. **Ctrl/⌘+Z / Y** undo and redo.
- **Space** plays from the selection.
- With the mouse: click to select, Shift+click to select a passage, and in note input click on the staff to place a note.
- Press **?** in the editor for the full list.

Supported so far: a grand staff (treble + bass, one voice each), any key, simple and compound time signatures, pickup bars, ties, chords and dotted notes. Changing the time signature re-bars the music. Guitar tab and Guitar Pro files can be played but not edited.

