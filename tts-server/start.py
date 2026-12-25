"""Start Piper's HTTP server and load every voice before reporting ready."""
import json
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

URL = "http://127.0.0.1:5000"
READY = Path("/tmp/ready")
WARMUP = {"es_MX-claude-high": "Hola.", "en_US-amy-medium": "Hello."}

READY.unlink(missing_ok=True)
server = subprocess.Popen(
    [sys.executable, "/serve.py", "--host", "0.0.0.0",
     "--port", "5000", "--data-dir", "/voices", "-m", "es_MX-claude-high"]
)
signal.signal(signal.SIGTERM, lambda *_: server.terminate())

while server.poll() is None:
    try:
        urllib.request.urlopen(f"{URL}/health", timeout=2).read()
        break
    except OSError:
        time.sleep(0.3)

if server.poll() is None:
    for voice, text in WARMUP.items():
        request = urllib.request.Request(
            f"{URL}/synthesize",
            json.dumps({"text": text, "voice": voice}).encode(),
            {"Content-Type": "application/json"},
        )
        urllib.request.urlopen(request, timeout=60).read()
    READY.touch()
    print("Voices loaded, ready.", flush=True)

sys.exit(server.wait())
