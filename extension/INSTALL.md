# Install "Read This"

The steps are the same in Chrome and Chromium, version 116 or later.

## Before you start

Open <http://monet.ppamo:5002> in the browser. If the voice test page does not load, fix the network or the server first. To ask by voice, <http://monet.ppamo:5003> must open too, and to get answers, <http://monet.ppamo:5004/ready> must say that it is ready.

## Install

1. Copy this `extension` folder to a permanent place on the machine, such as `~/read-this`. The browser loads it from there every time, so do not move or delete it.
2. Open `chrome://extensions`. The address is the same in Chromium.
3. Turn on **Developer mode**, at the top right.
4. Click **Load unpacked** and choose the folder that contains `manifest.json`.
5. Optional: click the puzzle icon in the toolbar and pin **Read This**.

## Use

- **Text on a page:** select it, right-click, and choose a voice under **Read This**.
- **A page, from a paragraph to the end:** right-click on the paragraph and choose a voice under **Read from here in…**. The current paragraph is highlighted. **Next**, in the side panel, skips to the following one. **Back** starts the paragraph again, and a double click goes to the previous one.
- **Any other text:** click the extension's icon, paste the text, and choose a voice. If the box for the text is closed, the clipboard button at the top opens it.
- **Ask about what you hear:** write in the box at the bottom of the side panel and press **Enter**. To speak instead, choose the language, press the microphone, speak, and press **Finish**; the text appears in the box, where you can correct it before you send it. The answer appears in the chat and is read aloud. **Pause**, under it, silences it, and **Play** reads it again. The paragraph you were at goes with the question, and so do those around it unless you turn off **Nearby text**. The last three answers go too, so you can ask "and when was that?"; **New chat** starts again from nothing. Beginning to write or to record pauses the reading; press the play button at the top to go on. The first time, a tab opens to ask for the microphone: choose **Allow**, close it, and press the microphone again.

If you change to another tab, the reading goes on, and a link at the top of the side panel takes you back to the page that is being read.

**Stop**, or closing the side panel, ends the reading. The side panel closes by itself if you close the tab, or the window, that is being read.

The last button at the top of the side panel opens the settings. There you can change the pause between paragraphs, turn off the preloading of the next one, stop the answers from being read aloud when they arrive, and choose how many previous answers go with each question, from 0 to 20.

## Update

1. Replace the contents of the folder with the new version.
2. In `chrome://extensions`, click the reload icon on **Read This**.
3. Reload the pages that were already open.

## Problems

| Problem | Solution |
|---|---|
| "Manifest file is missing" | Choose the folder that contains `manifest.json`, not the one above it. |
| No voices in the menu | Click the extension's icon to load them again, and check that the test page opens. |
| "Cannot reach the TTS server" | Check the address in the settings of the side panel: `http://monet.ppamo:5002`. |
| "Cannot reach the STT server" | Check that Listen-This is running on `monet`, and its address in the settings: `http://monet.ppamo:5003`. |
| "Cannot reach the answer server" | Check that Answer-This is running on `monet`, and its address in the settings: `http://monet.ppamo:5004`. |
| Any other error instead of an answer | Press **Save and test** in the settings, under that address: it checks the key and the model of the server. |
| The microphone is blocked | In the tab that the microphone opens, click the icon at the left of the address, allow the microphone, and reload it. |
| "No microphone was found" | Connect one, and choose it in the sound settings of the system. |
| "This page cannot be read" | Reload the page. Chrome protects some, such as its settings and the web store: there, copy the text and paste it into the side panel. |
| Only fails on a Mac | Allow the browser in System Settings > Privacy & Security > Local Network. |
