# PIPER - TTS

Text-to-speech for the local network, in Spanish and English:

- `tts-server-go/`: a Go server in Docker that runs [Piper](https://github.com/OHF-Voice/piper1-gpl) voices.
- `extension/`: a Chrome and Chromium extension that reads selected or pasted text aloud.

There is no authentication: anyone on the network can use the server. Do not forward its port to the internet.

## Server

Clients reach the server at `http://monet.ppamo:5002`, so `monet.ppamo` must resolve in the network's DNS. Docker needs an IP address to publish the port: set `TTS_BIND_IP` to the address of `monet.ppamo`, and reserve that address in the router.

```sh
cd tts-server-go
cp .env.example .env
docker compose up -d --build --wait
```

The build also runs the Go tests, which need the libraries and voices inside the image.

### Test page

Open `http://monet.ppamo:5002` in a browser to try the voices: write a text and listen to it with any voice and speed, or compare all voices with the same text.

### API

| Request | Response |
|---|---|
| `GET /` | Test page |
| `GET /voices` | JSON list of voices: `id`, `name`, `language`, `language_name`, `country`, `quality` |
| `GET /speech` | WAV audio, sent while it is generated. Query: `text`, `voice` (an `id`), and optional `length_scale` (1 is normal, 0.5 is twice as fast) |
| `POST /synthesize` | A complete WAV file, sent once it is all generated. JSON body with the same fields |
| `GET /health` | 200 once every voice is loaded |

```sh
curl -d '{"text": "Hola, esta es una prueba.", "voice": "es_MX-claude-high"}' \
  -o test.wav http://monet.ppamo:5002/synthesize
```

To listen to a text of any length, a client only needs an audio element:

```html
<audio autoplay src="http://monet.ppamo:5002/speech?voice=es_MX-claude-high&text=Hola"></audio>
```

The server first removes what only makes sense on screen: emojis, list bullets, Markdown marks, footnote numbers, and invisible characters. Web addresses are shortened to the site name. It then splits the text into sentences, and long sentences into clauses, and sends the audio of each as soon as it is ready. Sentences are separated by at least 0.6 s of silence at normal speed (`sentencePause` in `http.go`). It stops generating when the client disconnects, and waits when the client pauses. The text travels in the address, which can have up to about 1 MB. A streamed WAV does not state its length, so use `POST /synthesize` to save a file.

Chunks are synthesized one at a time, because each uses all the CPUs the container is allowed. Simultaneous clients take turns. If you change `cpus` in `compose.yaml`, change `TTS_THREADS` too.

### Adding a voice

Add a [Piper voice](https://huggingface.co/rhasspy/piper-voices) to `VOICES` in `tts-server-go/Dockerfile` and rebuild. The extension picks it up the next time the browser starts or the side panel opens.

## Extension

Requires Chrome or Chromium 116 or later. On each machine:

1. Copy the `extension` folder to a permanent location.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder.

The extension only sends the text and plays the audio that the server streams back.

To read text, select it, right-click, and choose a voice under **Piper Reader**. For other sources, click the extension's icon and paste the text into the side panel. Closing the panel stops the reading.

The extension reads the available voices from the server when the browser starts and when the side panel opens. If the server's address changes, set it under **Settings** in the side panel. To change the default for new installs, edit `extension/config.js` and `host_permissions` in `extension/manifest.json`.

If the server cannot be reached from a Mac, allow the browser under System Settings > Privacy & Security > Local Network.
