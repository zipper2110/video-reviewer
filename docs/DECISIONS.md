# Decisions to review

These choices were made while building the MVP without asking. Each one says what was chosen, why, and what the alternative would be. The ones marked **⚑** are the most worth a second look.

## Platform and stack

1. **Electron + React + TypeScript.** The built-in Chromium player handles H.264 (and HEVC on Windows, when the GPU supports it) with no extra work, and the UI is quick to iterate on. *Alternative:* Tauri (smaller install, but the system WebView's codec support varies) or a native toolkit (more work for video playback).
2. **Windows first.** You're on Windows, so CI builds a Windows installer and a portable exe. The code itself is cross-platform; macOS/Linux builds would only need a workflow job.
3. **ffmpeg is bundled.** CI downloads a full GPL Windows build (BtbN, falling back to gyan.dev) into the installer. It includes x264, x265, NVENC, Quick Sync and AMF. The lookup order is: the folder set in Settings, then the bundled copy, then PATH.

## Where things are stored

4. **⚑ All app data lives inside the library: `<library>/.video-reviewer/`.** That folder holds `project.json` (your decisions plus a `.bak` copy), `output/` (new files waiting for review), `trash/`, `thumbs/` and `previews/`. Outputs end up on the same drive as the originals, so replacing a file is an instant rename rather than a multi-GB copy, and the plan travels with the archive. *Downside:* it needs free space on that drive, and it adds a hidden folder to your archive. *Alternative:* a separate working folder, set in Settings.
5. **Videos are identified by their path relative to the library.** If you rename or move files outside the app between sessions, they appear as new videos, and the old entries show as missing.

## Deleting and replacing

6. **⚑ Nothing is ever deleted directly.** "Delete" and "replace original" both move the file into `.video-reviewer/trash/`, keeping its folder structure. You free the space explicitly with **Empty trash** on the Run tab. I chose this over the Windows Recycle Bin because the Recycle Bin silently deletes files permanently when they're larger than its size limit, which is common with 4K video. *Trade-off:* until you empty the trash, you save no space.
6b. **⚑ Nothing stays behind when you're done.** "Finish and clean up" on the Run tab permanently deletes the whole `.video-reviewer` folder after a confirmation that lists what goes: the trash, any results still waiting in Compare, previews, thumbnails and your notes. Your videos are not touched. Opening the folder again starts from scratch. (Your request.)
7. **Deletions happen during Run, not when you press Delete.** This follows your flow: decide first, execute later. Deletions run first in the queue, since they're instant and free space for the encodes.
8. **Accept is crash-safe.** Before moving anything, the app writes down what it's about to do. If the app or the PC dies halfway through, the next time you open the folder it either finishes the swap or rolls it back. If it can't do either, it marks the video failed with a message saying where the original is.

## Encoding

9. **⚑ The default encoder is "automatic": a hardware HEVC encoder if one works, else x265 on the CPU.** The order is NVIDIA → Intel Quick Sync → AMD → x265 → the H.264 encoders. Every encoder is test-run on a tiny clip at startup, so only working ones are offered. Hardware encoding is roughly 5 to 20 times faster. x265 gets a somewhat smaller file at the same quality. You can pin an encoder in Settings.
10. **⚑ HEVC (H.265) is the default output codec.** It's about 40% smaller than H.264 at the same quality, keeps 10-bit and HDR intact, and plays on Windows 10/11, phones and modern TVs. Outputs are tagged `hvc1` so Apple devices recognise them. *Risk:* very old players can't play HEVC. If that matters, pick an H.264 encoder in Settings.
11. **Quality is set with three presets (High / Balanced / Small) or a target bitrate.** The presets use constant-quality mode (CRF/CQ/ICQ). That automatically gives fewer bits to simple scenes and to videos that were already low quality. The exact values per encoder are in `src/core/ffmpegArgs.ts` (`QUALITY_TABLE`) and are a first guess worth tuning against your own footage. Target bitrate gives a predictable size. Only the bitrate mode can estimate the new size before running.
12. **"Shrink" defaults to 1080p, original frame rate, Balanced.** You can change this in Settings. The app never upscales and never raises the frame rate. Resolution means the short side, so for portrait videos "1080p" means 1080 pixels wide.
13. **Trim-only is a stream copy with no re-encode.** It's fast and lossless, but the cut can only start on a keyframe, so the app snaps the start back to the nearest keyframe (usually less than a second on phone footage). Trim combined with shrink is frame-accurate. Because a trim-only result has exactly the original's quality, it skips Compare: it replaces the original as soon as it's done, and the original still goes to the app trash. (Your request.)
14. **Only one trimmed range per video.** That matches "keep 1 minute in the middle". Keeping several pieces of one video would need a segment list and concatenation, which is the natural next step if you want it.
15. **One video is processed at a time.** A single 4K encode already keeps the GPU or CPU busy.
16. **Hardware decoding is on (`-hwaccel auto`), with an automatic retry in software if it fails.**
17. **Container rules.** `.mp4/.mov/.m4v/.mkv` keep their container. Everything else (`.avi`, `.wmv`, `.mts`, `.3gp`, `.webm`, ...) becomes `.mp4` when re-encoded. The audio is copied when the container allows it, otherwise it's converted to AAC 192k. Extra data tracks are dropped, for example GoPro telemetry and Apple's live-photo or timed-metadata tracks.

## Keeping metadata and names

18. **The name stays the same.** The new file takes the original's exact path. When the extension changes (`clip.avi` → `clip.mp4`) and that name is already taken, it becomes `clip (2).mp4`.
19. **What's carried over:**
    - Container tags: creation time, make/model, and GPS location. Location is also rewritten into the standard field, so Windows and Google Photos can read it. `.mov` files also keep Apple's `com.apple.quicktime.*` keys.
    - Audio track language.
    - Color and HDR flags.
    - File "Modified" and "Accessed" dates.
    - On Windows, also "Date created". This is done through PowerShell, which adds about a second per accepted video.
20. **When a video is trimmed, its creation time is moved forward by the trim start.** A clip cut from minute 3 then gets the timestamp of minute 3, so it sorts correctly in photo apps.

## Review UI

21. **Videos that can't be played directly get an automatic preview copy.** This covers AVI/WMV, and HEVC on machines without hardware HEVC decoding. In Review the copy is 540p. In Compare it's full resolution at near-lossless quality, so the comparison is still fair. These copies are kept in `previews/` and removed when you accept or reject the video, or empty the trash.
22. **Plans save automatically.** Setting a trim or turning on Shrink marks the video "Optimize" right away. Keep and Delete jump to the next undecided video; you can turn that off in Settings.
23. **The info panel shows "bits per pixel".** Values above about 0.15 are highlighted, which flags the "bad quality but huge bitrate" videos you mentioned.
24. **Compare starts playback with the original muted and kept in sync with the new one.** Zoom (1×/2×/4×) follows the mouse, and Flip (`T`) swaps the two in the same place, which shows compression artifacts better than side by side. A magnifier (`M`, on by default; 4×, 70 px radius, both adjustable in Settings) follows the mouse and shows the same spot of both videos, without smoothing, so individual pixels and compression blocks are visible. It also works during playback.

## Not in the MVP

These were left out to keep the scope small:

- Several kept ranges per video.
- Applying the same settings to many videos at once (a bulk action).
- Automatic quality metrics (VMAF/SSIM) next to the visual comparison.
- Encoding several videos in parallel.
- Code signing. Windows SmartScreen will warn the first time you run the installer.
- Rotated phone footage is rotated physically on re-encode, rather than keeping a rotation flag. It looks the same in every player I know of.
