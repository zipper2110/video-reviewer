# Video Reviewer

A desktop app for sifting through a personal video archive and making it smaller.

1. **Review.** Pick a folder. The app finds every video in it (subfolders included) and shows them one by one. For each one you decide: **keep**, **delete**, **trim** (keep only a part), and/or **shrink** (lower resolution, frame rate or bitrate). Nothing is changed yet; the app only remembers your decisions.
2. **Run.** The app applies the decisions with ffmpeg, one video at a time. Originals are left untouched.
3. **Compare** (only for re-encoded videos; trim-only results are lossless and replace the original directly). Watch the original and the new version side by side (or flip between them in place, with zoom). **Keep new, remove original** puts the new file in place of the original with the same name and dates. **Discard new, decide again** throws the new file away and sends the video back to Review.

Deleted videos and replaced originals are moved to a trash folder inside your library (`<library>/.video-reviewer/trash`), not deleted. Space is only freed when you press **Empty trash** on the Run tab. When you're done with a folder, **Finish and clean up** (also on the Run tab) deletes the whole `.video-reviewer` folder so nothing of the app is left in your library.

See [docs/DECISIONS.md](docs/DECISIONS.md) for the design decisions and their trade-offs.

## Install (Windows)

Download the latest build from the **Actions** tab → *Build* workflow → artifact `video-reviewer-windows`. It contains an installer and a portable `.exe`. Both include ffmpeg.

## Keyboard

| Review | | Compare | |
|---|---|---|---|
| `Space` | play / pause | `Space` | play / pause both |
| `←` `→` | seek 5 s (`Shift`: 1 s) | `Shift` + `←` `→` | step about one frame |
| `↑` `↓` | previous / next video | `T` | flip original/new |
| `K` | keep | `Z` | zoom 1× / 2× / 4× |
| `X` / `Del` | delete | `A` | keep new, remove original |
| `I` / `O` | trim start / end at the playhead | `D` | discard new, decide again |
| `R` | toggle shrink | | |
| `Enter` | next video | | |
| `U` | undo decision | | |

## Development

Requires Node 22+ and ffmpeg/ffprobe (on PATH, in `vendor/ffmpeg/`, or chosen in Settings).

```bash
npm install
npm run dev        # run the app with hot reload
npm test           # core tests (needs ffmpeg on PATH)
npm run typecheck
npm run dist:win   # Windows installer + portable exe in release/ (put ffmpeg.exe and ffprobe.exe in vendor/ffmpeg first)
```

Layout:

- `src/core/`: no Electron here. Scanning, probing, building ffmpeg commands, running jobs, accept/reject, trash. Covered by `tests/`.
- `src/main/`: the Electron main process. IPC, settings, and the `vr-media://` protocol that streams local files to the player.
- `src/renderer/`: the React UI (Review, Run, Compare, Settings).
- `src/shared/`: types shared by all three.
