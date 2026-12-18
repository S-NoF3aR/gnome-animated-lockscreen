# Animated Lock Screen

A GNOME Shell 51 extension that plays a looping, muted video behind the lock
screen (Super+L). It can also draw a live clock styled to match the video.

## Layout

```
extension/            the extension (uuid animated-lockscreen@local)
  metadata.json
  extension.js        loader: imports a fresh copy of impl.js whenever it is saved
  impl.js             the actual lock screen code and settings
tools/
  prepare-video.sh    converts any video into a lock-screen-ready loop
```

## Install

```sh
git clone https://github.com/S-NoF3aR/gnome-animated-lockscreen.git
cd gnome-animated-lockscreen
mkdir -p ~/.local/share/gnome-shell/extensions
ln -s "$PWD/extension" \
      ~/.local/share/gnome-shell/extensions/animated-lockscreen@local
```

Log out and back in once, so GNOME sees the new extension, then turn it on:

```sh
gnome-extensions enable animated-lockscreen@local
```

## Video

The extension plays the first of these files that exists:

```
~/.local/share/video-lockscreen/lockscreen.{webm,mp4,mkv,mov}
```

To convert a video:

```sh
tools/prepare-video.sh INPUT [WIDTHxHEIGHT] [FPS]   # defaults: 3440x1440, 30
```

It encodes the video as VP9 WebM, scaled to cover the given size. It also saves
a still frame and sets it as the normal GNOME lock-screen picture, which shows
if the video can't play. Make the video loop seamlessly, with the last frame
running into the first.

Each monitor gets its own crop of the same video (`cover`), or the whole video
with black bars (`contain`).

## Settings

Edit the constants at the top of `extension/impl.js`:

| Setting | Meaning |
| --- | --- |
| `FIT_MODE` | `'cover'` fills the monitor and crops the edges. `'contain'` shows the whole video with black bars. |
| `DIM` | Darkens the video. 0 = none, 1 = black. |
| `FADE_IN_MS` | How long the fade-in takes once the first frame arrives. |
| `DESIGN_CLOCK` | Draws a styled clock in place of GNOME's big centred clock. |
| `HIDE_HINT` | Hides GNOME's "Click or press a key" hint. |
| `CLOCK` | Position (in video pixels), fonts, colours and outline of that clock. |
| `SKIP_FADE_TO_BLACK` | Shows the lock screen straight away after Super+L. Without it, GNOME blanks the screen until you press a key. |
| `BLANK_AFTER_S` | With `SKIP_FADE_TO_BLACK`, fades to black and turns the monitors off after this many idle seconds on the lock screen (default 60, 0 = never). Any key or mouse move brings the lock screen back. |
| `BLANK_FADE_MS` | How long that fade to black takes. |
| `DEBUG` | Logs more detail to the journal. |

The clock fonts (Lilita One, M PLUS Rounded 1c ExtraBold) have to be
installed, for example in `~/.local/share/fonts/`.

The clock's default position is made for one particular 2580x1080 video. For
your own video, adjust `rightX` and `topY` in `CLOCK`, or set
`DESIGN_CLOCK = false` to keep GNOME's normal clock.

Saving `impl.js` applies the change straight away. You don't need to log out.

## How it works

- **No logout for changes.** GNOME caches an extension's modules until you
  log out. `extension.js` watches `impl.js`, copies it to a new file name in
  `$XDG_RUNTIME_DIR` on every save, and imports that copy, so the import is
  never served from the cache.
- **Video decoding.** GStreamer
  (`filesrc ! decodebin ! videoconvert ! appsink`) decodes RGBA frames. A
  `Clutter.Timeline` pulls them on the main thread and uploads them into one
  shared `St.ImageContent`, which every monitor uses.
- **Where the video goes.** The video sits above the unlock dialog's
  background group and below the clock and password prompt.
- **Pausing.** GNOME 51 no longer exposes whether the monitors are in power
  save. So the decoder pauses when the stage stops drawing frames for 2 s, and
  resumes on the next frame.
- **Skipping the fade to black.** The extension wraps
  `ScreenShield._lockScreenShown` so the lock doesn't fade to black or turn
  the screen off straight away. After `BLANK_AFTER_S` idle seconds it starts
  GNOME's own fade to black (the short lightbox), which turns the monitors
  off; input lifts it again.

## Debugging

```sh
journalctl --user -b -o cat | grep -E 'animated-lockscreen|JS ERROR'
```

For more detail (pipeline state, play/pause, idle fades), set `DEBUG = true`
in `impl.js`.

## License

GPL-2.0-or-later, see [LICENSE](LICENSE).
