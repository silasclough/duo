"""Keeps Whisper loaded and turns sound files into text. One JSON line in, one out. Works offline."""
import json, os, sys
os.environ["HF_HUB_OFFLINE"] = "1"
say = os.fdopen(os.dup(1), "w", buffering=1)
os.dup2(2, 1)  # anything a library prints must not mix with the answers
from faster_whisper import WhisperModel
model = WhisperModel("deepdml/faster-whisper-large-v3-turbo-ct2", device="mps", compute_type="float16")
say.write(json.dumps({"ready": True}) + "\n")
for line in sys.stdin:
    try:
        q = json.loads(line)
        # The names it should expect go in as if they were said just before. Silence is cut out first, so nothing is made up for it.
        hint = f"Notes about {', '.join(q['words'][:70])}." if q.get("words") else None
        parts, _ = model.transcribe(q["file"], language=q.get("language") or None, beam_size=5, vad_filter=True, condition_on_previous_text=False, initial_prompt=hint)
        say.write(json.dumps({"text": " ".join(p.text.strip() for p in parts).strip()}) + "\n")
    except Exception as e:
        say.write(json.dumps({"error": str(e)}) + "\n")
