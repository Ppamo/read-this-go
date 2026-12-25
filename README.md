# PIPER - TTS

Text-to-speech for the local network, in Spanish and English:

- `server/`: a Docker container running [Piper](https://github.com/OHF-Voice/piper1-gpl) with both voices built in.
- `extension/`: a Chrome and Chromium extension that reads selected or pasted text aloud.

There is no authentication: anyone on the network can use the server. Do not forward its port to the internet.

## Server

Set `TTS_BIND_IP` to the LAN address of the machine running Docker, and reserve that address in the router.

```sh
cd server
cp .env.example .env
docker compose up -d --build --wait
```

Open `http://<address>:5002` for Piper's test page, or request audio directly:

```sh
curl -H 'Content-Type: application/json' \
  -d '{"text": "Hola, esta es una prueba.", "voice": "es_MX-claude-high"}' \
  -o test.wav http://192.168.1.10:5002/synthesize
```

`serve.py` tunes Piper to use less memory and match the container's CPU limit. If you change `cpus` in `compose.yaml`, change `TTS_THREADS` too.

## Extension

Requires Chrome or Chromium 116 or later. On each machine:

1. Copy the `extension` folder to a permanent location.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder.

To read text, select it, right-click, and choose **Piper Reader** > **Read in Spanish** or **Read in English**. For other sources, click the extension's icon and paste the text into the side panel. Closing the panel stops the reading.

If the server's address changes, set it under **Settings** in the side panel. To change the default for new installs, edit `extension/config.js` and `host_permissions` in `extension/manifest.json`.

If the server cannot be reached from a Mac, allow the browser under System Settings > Privacy & Security > Local Network.

## Adding a language

1. Add the [voice](https://huggingface.co/rhasspy/piper-voices) to `server/Dockerfile` and to `WARMUP` in `server/start.py`, then rebuild.
2. Add an entry to `LANGUAGES` in `extension/config.js`, then reload the extension.

## Tests

```sh
node --test tests/*.test.mjs
```
