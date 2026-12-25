"""Keeps the Kokoro voice loaded and turns sentences into sound files. JSON lines in and out. Offline."""
import json, os, sys
say = os.fdopen(os.dup(1), "w", buffering=1)
os.dup2(2, 1)
import soundfile
from kokoro_onnx import Kokoro
k = Kokoro(os.path.join(sys.argv[1], "kokoro-v1.0.int8.onnx"), os.path.join(sys.argv[1], "voices-v1.0.bin"))
k.create("Ready.", voice="af_heart", lang="en-us")  # the first one is slow, so do it now
say.write(json.dumps({"ready": True}) + "\n")
for line in sys.stdin:
    m = json.loads(line)
    try:
        a, r = k.create(m["text"], voice=m["voice"], speed=m["speed"], lang="en-gb" if m["voice"][0] == "b" else "en-us")
        soundfile.write(m["file"], a, r)
        say.write(json.dumps({"id": m["id"], "file": m["file"]}) + "\n")
    except Exception as e:
        say.write(json.dumps({"id": m["id"], "error": str(e)}) + "\n")
