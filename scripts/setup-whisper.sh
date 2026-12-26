#!/bin/bash
# Sets up Whisper for dictation in Duo's own folder. Downloads its model (1.5 GB) unless it is already on this Mac.
set -euo pipefail
D="${DUO_DATA:-$HOME/Library/Application Support/Duo}/whisper"
[ -x "$D/bin/python" ] || uv venv --quiet --python 3.12 "$D"
uv pip install --quiet --python "$D/bin/python" faster-whisper==1.2.1 "av<16" ctranslate2==4.9.5
"$D/bin/python" -c 'from huggingface_hub import snapshot_download as get; get("deepdml/faster-whisper-large-v3-turbo-ct2")'
echo "Whisper is ready."
