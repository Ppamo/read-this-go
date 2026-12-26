# READ THIS - GO

Text-to-speech for the local network, in Spanish and English:

- A Go server in Docker that runs [Piper](https://github.com/OHF-Voice/piper1-gpl) voices, at the top of the repository.
- `extension/`: a Chrome and Chromium extension that reads web pages, and selected or pasted text, aloud.

There is no authentication: anyone on the network can use the server. Do not forward its port to the internet.

## Server

Clients reach the server at `http://monet.ppamo:5002`, so `monet.ppamo` must resolve in the network's DNS. Docker needs an IP address to publish the port: set `TTS_BIND_IP` to the address of `monet.ppamo`, and reserve that address in the router.

```sh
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

Add a [Piper voice](https://huggingface.co/rhasspy/piper-voices) to `VOICES` in `Dockerfile` and rebuild. The extension picks it up the next time the browser starts or the side panel opens.

## Extension

Requires Chrome or Chromium 116 or later. See [how to install it](extension/INSTALL.md).

The extension only sends the text and plays the audio that the server streams back. It keeps the audio of the current paragraph in memory, so **Back** does not generate it again.

To read text, select it, right-click, and choose a voice under **Read-This**. For other sources, click the extension's icon and paste the text into the side panel. Closing the panel stops the reading.

To read a page from a given point, right-click on a paragraph and choose a voice under **Read from here in…**. The extension highlights that paragraph, reads it, and moves on to the next one until the end. **Next** in the side panel skips the current paragraph. **Back** starts it again, and a double click goes to the previous one. If the page marks its main content (`<main>` or a single `<article>`), only that is read. Menus, sidebars, and footers are left out, unless you start in one of them. Hidden text is never read.

Chrome does not tell extensions which paragraph was right-clicked, so a small script (`extension/modes/page-content.js`) runs in every page to remember it. This is why Chrome says that the extension can read and change data on all websites. The script sends nothing until you choose a voice.

The extension reads the available voices from the server when the browser starts and when the side panel opens. If the server's address changes, set it under **Settings** in the side panel. To change the default for new installs, edit `extension/config.js` and `host_permissions` in `extension/manifest.json`.

If the server cannot be reached from a Mac, allow the browser under System Settings > Privacy & Security > Local Network.

### Adding a reading mode

Each way of getting text is a module in `extension/modes/`: `selection.js` reads the selected text, and `page.js` a page by paragraphs, from the one that was right-clicked. A mode says where its menu items appear, and gives the side panel one segment of text at a time. The panel takes care of the audio, the speed, and the Back, Pause, Next, and Stop buttons.

```js
export const title = {
  id: "title",
  title: "Read the title in", // followed by the language and the voice
  contexts: ["page"],
  // In the background, when the user picks the menu item.
  async request(info, tab) {
    return { text: tab.title };
  },
  // In the side panel. Each `yield` waits until its text was read or skipped.
  async *read({ text }) {
    yield { text };
  },
};
```

Then add it to the list in `extension/modes/index.js`, which documents the whole interface.

### Looking for memory leaks

The side panel keeps the audio of the current paragraph in memory, and must release it when it moves to another one or stops. To check it, with Node 22 or later and Chrome installed:

```sh
node tests/leaks.mjs
```

It takes about 20 seconds. It uses the real panel in a temporary, invisible Chrome with a fake TTS server, repeats each action (Next, Back, Stop, reaching the end), and prints what was still in memory before and after the rounds:

| Column | If it grows |
|---|---|
| Blob addresses | An address was not revoked, so Chrome keeps its audio |
| Blobs | Something still refers to audio files given to the player |
| Buffers (MB) | Something still refers to downloaded audio |

One address and one paragraph of audio are normal while reading, and nothing after Stop. The command ends with an error if there is a leak.
