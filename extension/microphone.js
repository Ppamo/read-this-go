// Chrome does not ask for the microphone in a side panel, so this page does it.
const result = document.getElementById("result");
try {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  for (const track of stream.getTracks()) track.stop();
  result.textContent = "Done. Close this tab, and press the microphone in the side panel.";
} catch (error) {
  result.className = "error";
  result.textContent = error.name === "NotFoundError"
    ? "No microphone was found. Connect one and reload this page."
    : "The microphone is blocked. Click the icon at the left of the address, allow the microphone, and reload this page.";
}
