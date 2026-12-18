#!/usr/bin/env bash
# Convert any video into a lock-screen-ready loop for the "Video Lock Screen"
# GNOME extension, and set a still frame from it as the fallback lock image.
#
# Usage: prepare-video.sh INPUT [WIDTHxHEIGHT] [FPS]
#   WIDTHxHEIGHT  size the video must cover (default: 3440x1440, your largest monitor)
#   FPS           frame rate cap (default: 30)
set -euo pipefail

in=${1:?usage: prepare-video.sh INPUT [WIDTHxHEIGHT] [FPS]}
size=${2:-3440x1440}
fps=${3:-30}
w=${size%x*}; h=${size#*x}
dir="$HOME/.local/share/video-lockscreen"
out="$dir/lockscreen.webm"
still="$dir/lockscreen-still.png"

mkdir -p "$dir"
rm -f "$dir"/lockscreen.{webm,mp4,mkv,mov}.tmp

# Scale (keeping aspect) so it covers WxH; the extension crops per monitor.
# VP9 is hardware-decoded on your GPU, and decoded in software as a fallback.
ffmpeg -hide_banner -y -i "$in" -an \
  -vf "fps=$fps,scale=$w:$h:force_original_aspect_ratio=increase:force_divisible_by=2,format=yuv420p" \
  -c:v libvpx-vp9 -crf 32 -b:v 0 -row-mt 1 -deadline good -cpu-used 2 \
  -f webm "$out.tmp"
rm -f "$dir"/lockscreen.{mp4,mkv,mov}
mv "$out.tmp" "$out"

# Fallback still: frame at 1s (or the first frame for very short clips).
ffmpeg -hide_banner -loglevel error -y -ss 1 -i "$out" -frames:v 1 "$still" ||
  ffmpeg -hide_banner -loglevel error -y -i "$out" -frames:v 1 "$still"
gsettings set org.gnome.desktop.screensaver picture-uri "file://$still"

echo "Done: $out ($(du -h "$out" | cut -f1)), fallback still: $still"
