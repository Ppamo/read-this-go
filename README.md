# READ THIS - GO

Text-to-speech for the local network, in Spanish and English:

- A Go server in Docker that runs [Piper](https://github.com/OHF-Voice/piper1-gpl) voices, at the top of the repository.
- `extension/`: a Chrome and Chromium extension that reads web pages, and selected or pasted text, aloud. It also answers questions about them, spoken or written, with the servers of [listen-this-go](https://github.com/ppamo/listen-this-go) and answer-this-go.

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
| `POST /v1/audio/speech`, `GET /v1/models` | The same as in OpenAI's API, for [LiteLLM](#litellm) |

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

### LiteLLM

The server also understands the speech requests of OpenAI's API, so [LiteLLM](https://docs.litellm.ai/docs/text_to_speech) can offer it as one more model. Add it to `config.yaml`:

```yaml
model_list:
  - model_name: read-this
    litellm_params:
      model: openai/piper
      api_base: http://monet.ppamo:5002/v1
      api_key: none  # not checked, but without it LiteLLM may send the key of OpenAI
    model_info:
      mode: audio_speech
      health_check_voice: es_MX-claude-high  # LiteLLM would try "alloy", which is not here
```

To add it from LiteLLM's web page instead, the provider is **OpenAI-Compatible**, the model `piper`, and the mode `audio_speech`. The provider **Custom** does not work: it fails with "Unable to map the custom llm provider". `health_check_voice` goes in the model info, as JSON: `{"health_check_voice": "es_MX-claude-high"}`.

The host where LiteLLM runs must resolve `monet.ppamo`. Then, with the address and a key of LiteLLM:

```sh
curl http://llm:4000/v1/audio/speech -o test.mp3 \
  -H "Authorization: Bearer $LITELLM_KEY" -H 'Content-Type: application/json' \
  -d '{"model": "read-this", "voice": "es_MX-claude-high", "input": "Hola, esta es una prueba."}'
```

| Field | Content |
|---|---|
| `input` | The text |
| `voice` | An `id` of `GET /voices`. The names of OpenAI's voices are not valid |
| `response_format` | `mp3`, the default, which is sent while it is generated, or `wav`, sent once it is complete |
| `speed` | From 0.25 to 4. 1 is normal, 2 is twice as fast |

Other fields are ignored, `model` too, because there is only one. Errors have the format of OpenAI's.

### Adding a voice

Add a [Piper voice](https://huggingface.co/rhasspy/piper-voices) to `VOICES` in `Dockerfile` and rebuild. The extension picks it up the next time the browser starts or the side panel opens.

## Extension

Requires Chrome or Chromium 116 or later. See [how to install it](extension/INSTALL.md).

The extension only sends the text and plays the audio that the server streams back. It keeps the audio of the current paragraph in memory, so **Back** does not generate it again. Once that audio has arrived, it downloads the next paragraph's, so there is no wait between them.

To read text, select it, right-click, and choose a voice under **Read-This**. For other sources, click the extension's icon and paste the text into the side panel. The clipboard button at the top opens and closes the box for it. Closing the panel stops the reading. If another tab is in front, a link at the top of the panel goes back to the one that is being read. Closing the tab that the text came from, or its window, while it is read or paused also closes the panel. Pasted text does not depend on any tab.

To read a page from a given point, right-click on a paragraph and choose a voice under **Read from here in…**. The extension highlights that paragraph, reads it, and moves on to the next one until the end. **Next** in the side panel skips the current paragraph. **Back** starts it again, and a double click goes to the previous one. If the page marks its main content (`<main>` or a single `<article>`), only that is read. Menus, sidebars, and footers are left out, unless you start in one of them. Hidden text is never read.

Chrome does not tell extensions which paragraph was right-clicked, so a small script (`extension/modes/page-content.js`) runs in every page to remember it. This is why Chrome says that the extension can read and change data on all websites. The script sends nothing until you choose a voice.

The extension reads the available voices from the server when the browser starts and when the side panel opens. If the server's address changes, set it in the settings, which the last button at the top of the side panel opens. To change the default for new installs, edit `extension/config.js` and `host_permissions` in `extension/manifest.json`.

### Asking

The questions and their answers are a chat, in the middle of the side panel. A question can be written in the box at the bottom, or spoken: the microphone records up to 30 seconds, in Spanish or English. **Finish** sends the recording to the STT server, and the text appears in the box, where it can be corrected. The arrow, or **Enter**, sends the question to the server that answers; **Shift+Enter** begins a new line. **Discard** drops a recording. **Cancel** stops waiting for an answer, and takes the question back to the box, or leaves it in the chat if there is already another one in the box. A question that failed or was cancelled can be tried again from the chat. Beginning to write or to record pauses the reading, which goes on only when its play button is pressed.

These go with each question:

- **The paragraph** that was being read when the person began to speak or to write, even if the reading went on, or the last one if it stopped. The line **About** shows which one it is, and then the chat does, above the question. With selected or pasted text, it is all of that text.
- **The paragraphs before and after it**, if **Nearby text** is on. Selected and pasted text has none.
- **The address of the page**, which pasted text does not have. The server removes its parameters before the model sees it, and the model does not open the page.
- **The last questions and their answers**, so that one question can follow from another. There are three unless **Previous answers to send with each question**, in the settings, says another number, from 0 to 20. They can be about other pages. If they add up to more than 20,000 characters, the oldest are left out. A line in the chat shows which messages are not sent.

Nothing is sent to the model until the question is sent.

The chat shows the last 50 questions that were answered. They are kept in memory, also when the side panel closes, and all the windows share them. They are lost when the browser closes, or with **New chat**. Questions that failed or were cancelled are lost when the panel closes.

Each answer is read aloud when it arrives, and again with the **Play** under it, at the same speed as the rest, with a voice for the language it is written in. If that is not clear, as in very short answers, it uses the language chosen for the questions. The reading pauses, and keeps its place until its own play button is pressed.

Chrome does not ask for permission to use the microphone in a side panel. The first time, the extension opens a page in a tab to ask for it.

The microphone is on only while recording, and closing the panel turns it off. When a recording starts, the extension tells the server, so that it gets ready, and stops preloading the next paragraph until the text arrives. The browser converts the recording to the format that the server needs. The parts are:

| File in `extension/` | What it does |
|---|---|
| `question.js` | The box for the question: recording, writing and sending |
| `chat.js` | Shows the questions and the answers |
| `speaker.js` | Reads the answers aloud |
| `history.js` | Keeps the last questions and answers, and chooses which to send |
| `recorder.js` | Records, and converts to WAV, 16-bit PCM, 16,000 Hz, mono |
| `stt.js` | Talks to the STT server, and lists the languages |
| `llm.js` | Talks to the server that answers |
| `request.js` | What `stt.js` and `llm.js` share: time limits and errors |
| `microphone.html` | Asks for permission |

The reading works without the other two servers, and written questions do not need the STT server. Their addresses are also in the settings, and the defaults are in `extension/config.js`.

If the server cannot be reached from a Mac, allow the browser under System Settings > Privacy & Security > Local Network.

Three more options in the settings apply as soon as they are changed:

| Option | Default | Effect |
|---|---|---|
| **Preload the next paragraph** | On | Without it, the audio of each paragraph is requested when the one before it ends |
| **Pause between paragraphs (seconds)** | 0.6 | From 0 to 10, at any speed. It is a minimum: the pause is longer if the audio is not ready by then. The short silence that voices leave at the start and end is added to it. **Next** and **Back** do not wait |
| **Read the answers aloud when they arrive** | On | It pauses the reading, if it is going on. Without it, an answer is read when its **Play** is pressed |

### Adding a reading mode

Each way of getting text is a module in `extension/modes/`: `selection.js` reads the selected text, and `page.js` a page by paragraphs, from the one that was right-clicked. A mode says where its menu items appear, and gives the side panel one segment of text at a time. The panel takes care of the audio, the speed, and the Back, Pause, Next, and Stop buttons.

```js
export const title = {
  id: "title",
  title: "Read the title in", // followed by the language and the voice
  contexts: ["page"],
  // In the background, when the user picks the menu item.
  async request(info, tab) {
    // Closing that tab closes the panel. The address goes with the questions.
    return { text: tab.title, tabId: tab.id, url: tab.url };
  },
  // In the side panel. Each `yield` waits until its text was read or skipped.
  async *read({ text }) {
    yield { text };
  },
};
```

If a segment also has `nextText`, the text of the one that follows, the panel can preload its audio. That text and `previousText` also go with the questions. Then add the mode to the list in `extension/modes/index.js`, which documents the whole interface.

### Testing the questions

With Node 22 or later and Chrome installed:

```sh
node tests/voice.mjs
```

It takes about a minute, 30 seconds of which are the longest recording. It uses the real panel in a temporary, invisible Chrome, with a fake microphone and fake servers. To also try the real STT server, add a WAV file that the microphone will hear:

```sh
node tests/voice.mjs ../listen-this-go/testdata/es1.wav
```

### Looking for memory leaks

The side panel keeps the audio of the current paragraph in memory, and that of the next one if it is preloaded. It must release them when it moves on or stops. To check it, with Node 22 or later and Chrome installed:

```sh
node tests/leaks.mjs
```

It takes about half a minute. It uses the real panel in two temporary, invisible Chromes with a fake TTS server, one with preloading and one without. It repeats each action (Next, Back, Stop, reaching the end), and prints what was still in memory before and after the rounds:

| Column | If it grows |
|---|---|
| Blob addresses | An address was not revoked, so Chrome keeps its audio |
| Blobs | Something still refers to audio files given to the player |
| Buffers (MB) | Something still refers to downloaded audio |

While reading, one address is normal, and one paragraph of audio, or two with preloading. After Stop, nothing is. The command ends with an error if there is a leak.
