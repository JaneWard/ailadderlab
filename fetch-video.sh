#!/bin/bash
# Downloads the homepage explainer video from HeyGen onto this server.
cd "$(dirname "$0")"
mkdir -p data/media
URL="${1:-https://resource2.heygen.ai/aws_pacific/avatar_tmp/47bfa1c247c6401a9fcfc73761b9dc6f/vad1bdfe441794a559442f4aa605d2e79/caption_be152db11a3d4fc89ea07f3006475816.mp4}"
echo "== Downloading the video... =="
if curl -fSL -o data/media/vsl.tmp "$URL"; then
  mv data/media/vsl.tmp data/media/vsl.mp4
  echo ""
  echo "== DONE. The video is on your homepage: https://ailadderlab.com =="
else
  rm -f data/media/vsl.tmp
  echo ""
  echo "== Download failed. The HeyGen link may have expired: ask Claude for a fresh one. =="
fi
