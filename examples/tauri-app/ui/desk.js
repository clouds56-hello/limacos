const invoke = window.__TAURI__.core.invoke;
const next = document.getElementById("next");
const reset = document.getElementById("reset");
const statusText = document.getElementById("status");
const wave = document.getElementById("wave");
const modes = [
  ["standby", "Standby", "Go live"],
  ["live", "On air", "Hold"],
  ["hold", "On hold", "Stand by"],
];

for (let index = 0; index < 24; index++) wave.appendChild(document.createElement("i"));

// The webview only displays the mode that Rust returns. Every click makes
// a round trip to the native command handler, including the initial read.
async function request(action) {
  next.disabled = reset.disabled = true;
  try {
    const index = await invoke("signal", { action });
    const [mode, label, button] = modes[index];
    document.body.dataset.mode = mode;
    statusText.textContent = label;
    next.textContent = button;
    next.disabled = reset.disabled = false;
  } catch {
    delete document.body.dataset.mode;
    statusText.textContent = "Offline";
  }
}

next.onclick = () => request("next");
reset.onclick = () => request("reset");
document.getElementById("quit").onclick = () => invoke("quit");
request("read");
