#!/bin/bash
# Gives Duo its own small Python with Parakeet (more accurate dictation) and the Kokoro voice, and
# downloads both models: about 2.5 GB the first time. Optional: without it Duo uses Apple's
# recognition and a Mac voice. Files already here are kept. Pass --offline to download nothing.
set -euo pipefail
ROOT="${DUO_DATA:-$HOME/Library/Application Support/Duo}"; D="$ROOT/parakeet"; K="$ROOT/kokoro"; OFF="${1:-}"
uv venv --quiet --allow-existing --python 3.12 "$D"
uv pip install --quiet ${OFF:+"$OFF"} --python "$D/bin/python" parakeet-mlx kokoro-onnx soundfile
mkdir -p "$K"
for f in kokoro-v1.0.int8.onnx voices-v1.0.bin; do
  [ ! -s "$K/$f" ] || continue
  if [ "$OFF" = --offline ]; then echo "Missing $K/$f. Run this again without --offline."; exit 1; fi
  echo "Downloading $f"; curl -fL --retry 3 --progress-bar -o "$K/$f.part" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f"; mv "$K/$f.part" "$K/$f"
done
# Duo itself only ever loads Parakeet offline, so fetch it here.
[ "$OFF" != --offline ] || export HF_HUB_OFFLINE=1
"$D/bin/python" - <<'PY'
from huggingface_hub import hf_hub_download
for f in ("config.json", "model.safetensors"):
    hf_hub_download("mlx-community/parakeet-tdt-0.6b-v3", f)
import parakeet_mlx, kokoro_onnx
print("Parakeet and Kokoro are ready in Duo")
PY
