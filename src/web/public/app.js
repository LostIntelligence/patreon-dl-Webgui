const tokenInput = document.querySelector("#access-token");
const tokenStorageKey = "patreon-dl-web-token";
tokenInput.value = sessionStorage.getItem(tokenStorageKey) || "";

const elements = {
  serviceState: document.querySelector(".service-state"),
  serviceLabel: document.querySelector("#service-label"),
  contentLink: document.querySelector("#content-link"),
  targetURL: document.querySelector("#target-url"),
  cookie: document.querySelector("#patreon-cookie"),
  analysisStatus: document.querySelector("#analysis-status"),
  analysisResult: document.querySelector("#analysis-result"),
  resultDescription: document.querySelector("#result-description"),
  resultURL: document.querySelector("#result-url"),
  cookieStatus: document.querySelector("#cookie-status"),
  downloadButton: document.querySelector("#download-button"),
  abortButton: document.querySelector("#abort-button"),
  downloadState: document.querySelector("#download-state"),
  downloadDot: document.querySelector("#download-dot"),
  logOutput: document.querySelector("#log-output"),
  logCount: document.querySelector("#log-count"),
  toast: document.querySelector("#toast")
};

let logCount = 0;
let toastTimer;

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 3500);
}

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${tokenInput.value.trim()}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}

function setDownloading(downloading) {
  elements.downloadState.textContent = downloading ? "RUNNING" : "IDLE";
  elements.downloadDot.parentElement.classList.toggle("running", downloading);
  elements.downloadButton.disabled = downloading || elements.analysisResult.hidden;
  elements.abortButton.disabled = !downloading;
}

function addLog(text, level = "info") {
  if (elements.logOutput.querySelector(".empty-log")) elements.logOutput.replaceChildren();
  const row = document.createElement("div");
  row.className = `log-entry ${level}`;
  row.textContent = text;
  elements.logOutput.append(row);
  elements.logOutput.scrollTop = elements.logOutput.scrollHeight;
  logCount += 1;
  elements.logCount.textContent = `${logCount} ${logCount === 1 ? "entry" : "entries"}`;
}

async function connectEvents() {
  const response = await fetch("/api/events", { headers: { Authorization: `Bearer ${tokenInput.value.trim()}` } });
  if (!response.ok || !response.body) throw new Error("Could not connect to download events.");
  elements.serviceState.classList.add("ready");
  elements.serviceLabel.textContent = "Connected";
  void (async () => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() || "";
      for (const event of events) {
        const type = event.match(/^event: (.+)$/m)?.[1];
        const payloadText = event.match(/^data: (.+)$/m)?.[1];
        if (!type || !payloadText) continue;
        const payload = JSON.parse(payloadText);
        if (type === "log") addLog(payload.text, payload.level);
        if (type === "status") setDownloading(payload.downloading);
        if (type === "complete") {
          setDownloading(false);
          showToast(payload.error || (payload.aborted ? "Download stopped." : "Download complete."));
        }
      }
    }
  })().catch((error) => showToast(error.message));
}

async function refreshSession() {
  const session = await api("/session");
  elements.contentLink.href = `http://${location.hostname}:${session.contentPort}`;
  elements.analysisResult.hidden = !session.hasAnalysis;
  if (session.hasAnalysis) {
    elements.resultDescription.textContent = session.analysisDescription;
    elements.resultURL.href = session.analysisTargetURL;
    elements.resultURL.textContent = session.analysisTargetURL;
    elements.cookieStatus.textContent = session.cookieFound ? "Patreon session cookie detected" : "No Patreon cookie detected; public content only";
  }
  setDownloading(session.downloading);
}

async function authenticate() {
  if (!tokenInput.value.trim()) throw new Error("Enter the WEB_TOKEN value first.");
  sessionStorage.setItem(tokenStorageKey, tokenInput.value.trim());
  await refreshSession();
  await connectEvents();
}

tokenInput.addEventListener("change", () => {
  sessionStorage.setItem(tokenStorageKey, tokenInput.value.trim());
  authenticate().catch((error) => showToast(error.message));
});

document.querySelector("#analyze-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  elements.analysisResult.hidden = true;
  elements.downloadButton.disabled = true;
  elements.analysisStatus.textContent = "Fetching Patreon page…";
  try {
    const result = await api("/analyze", {
      method: "POST",
      body: JSON.stringify({ url: elements.targetURL.value, cookie: elements.cookie.value })
    });
    elements.analysisResult.hidden = false;
    elements.resultDescription.textContent = result.description;
    elements.resultURL.href = result.targetURL;
    elements.resultURL.textContent = result.targetURL;
    elements.cookieStatus.textContent = result.cookieFound ? "Patreon session cookie detected" : "No Patreon cookie detected; public content only";
    elements.analysisStatus.textContent = "Target ready";
    elements.downloadButton.disabled = false;
    elements.cookie.value = "";
    showToast("Target analysis complete.");
  } catch (error) {
    elements.analysisStatus.textContent = "Analysis failed";
    showToast(error.message);
  } finally { button.disabled = false; }
});

elements.downloadButton.addEventListener("click", async () => {
  try {
    await api("/download", { method: "POST", body: JSON.stringify({}) });
    addLog("Download queued", "info");
  } catch (error) { showToast(error.message); }
});

elements.abortButton.addEventListener("click", async () => {
  try { await api("/abort", { method: "POST", body: JSON.stringify({}) }); }
  catch (error) { showToast(error.message); }
});

document.querySelector("#clear-log").addEventListener("click", () => {
  elements.logOutput.innerHTML = '<div class="empty-log"><span class="empty-mark">⌁</span><p>Activity will appear here</p><small>Analyze a page to prepare a download.</small></div>';
  logCount = 0;
  elements.logCount.textContent = "0 entries";
});

if (tokenInput.value) authenticate().catch((error) => showToast(error.message));