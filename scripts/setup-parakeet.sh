#!/bin/bash
# Gives Duo its own small Python with Parakeet, for more accurate dictation. Optional: without it
# Duo uses Apple's recognition alone. Pass --offline to use only packages already on this Mac.
set -euo pipefail
D="${DUO_DATA:-$HOME/Library/Application Support/Duo}/parakeet"
uv venv --quiet --allow-existing --python 3.12 "$D"
uv pip install --quiet ${1:-} --python "$D/bin/python" parakeet-mlx kokoro-onnx soundfile
"$D/bin/python" -c "import parakeet_mlx; print('Parakeet is ready in Duo')"
