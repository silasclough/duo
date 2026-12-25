"""Keeps Parakeet loaded and turns sound files into text. One JSON line in, one out. Works offline."""
import json, os, sys
os.environ["HF_HUB_OFFLINE"] = "1"
say = os.fdopen(os.dup(1), "w", buffering=1)
os.dup2(2, 1)  # anything a library prints must not mix with the answers
from parakeet_mlx import from_pretrained
model = from_pretrained("mlx-community/parakeet-tdt-0.6b-v3")
say.write(json.dumps({"ready": True}) + "\n")
for line in sys.stdin:
    try:
        r = model.transcribe(json.loads(line)["file"], chunk_duration=120.0, overlap_duration=15.0)
        say.write(json.dumps({"text": r.text.strip()}) + "\n")
    except Exception as e:
        say.write(json.dumps({"error": str(e)}) + "\n")
