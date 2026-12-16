// Student viewer. Viewers only watch; nothing here sends input to the teacher's computer.

const el = (id) => document.getElementById(id);

const S = {
  code: null,
  ws: null,
  wsRetry: 0,
  wsTimer: null,
  pingTimer: null,
  pc: null,
  publisher: null,
  trackName: null,
  resubTimer: null,
};

function setConn(text, kind) {
  el("connBadge").textContent = text;
  el("connBadge").className = `badge ${kind}`;
}

function setLive(text, kind) {
  el("liveBadge").textContent = text;
  el("liveBadge").className = `badge ${kind}`;
}

function showScreen(name) {
  el("waitingView").classList.toggle("hidden", name !== "waiting");
  el("liveView").classList.toggle("hidden", name !== "live");
}

function showNotice(text) {
  el("notice").textContent = text || "";
}

// ---------- joining ----------

async function joinByCode(raw) {
  const code = (raw || "").trim().toUpperCase();
  el("joinError").textContent = "";
  try {
    await api(`/api/classroom/${code}`);
  } catch {
    el("joinError").textContent = "That classroom code was not found. Check with your teacher.";
    return false;
  }
  S.code = code;
  localStorage.setItem("cb_code", code);
  el("classLabel").textContent = `Classroom ${code}`;
  connect();
  return true;
}

el("joinForm").addEventListener("submit", (e) => {
  e.preventDefault();
  joinByCode(el("codeInput").value);
});

// ---------- websocket (state updates; no polling) ----------

function connect() {
  clearTimeout(S.wsTimer);
  clearInterval(S.pingTimer);
  if (S.ws) {
    S.ws.onclose = null;
    S.ws.close();
  }

  const proto = location.protocol === "https:" ? "wss" : "ws";
  setConn("Connecting…", "warn");
  const ws = new WebSocket(`${proto}://${location.host}/api/classroom/${S.code}/ws`);
  S.ws = ws;

  ws.onopen = () => {
    S.wsRetry = 0;
    setConn("Connected", "ok");
    // Keep the connection alive through school network idle timeouts.
    S.pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 25000);
  };

  ws.onmessage = (e) => {
    if (e.data === "pong") return;
    handleState(JSON.parse(e.data));
  };

  ws.onclose = () => {
    clearInterval(S.pingTimer);
    setConn("Reconnecting…", "warn");
    const delay = Math.min(1000 * 2 ** S.wsRetry, 10000);
    S.wsRetry += 1;
    S.wsTimer = setTimeout(connect, delay);
  };
}

function handleState(s) {
  if (!s.active) {
    if (S.publisher) {
      tearDownPeer();
      S.publisher = null;
      S.trackName = null;
      showNotice("The teacher has ended the broadcast. You are back on the waiting screen.");
    }
    showScreen("waiting");
    return;
  }

  // Already watching this publisher and the connection is healthy.
  if (s.sessionId === S.publisher && S.pc && S.pc.connectionState === "connected") return;

  S.publisher = s.sessionId;
  S.trackName = s.trackName;
  showNotice("");
  subscribe();
}

// ---------- WebRTC subscribe via Cloudflare Realtime SFU ----------

function tearDownPeer() {
  clearTimeout(S.resubTimer);
  if (S.pc) {
    S.pc.close();
    S.pc = null;
  }
  el("video").srcObject = null;
}

function scheduleResubscribe(delayMs) {
  clearTimeout(S.resubTimer);
  S.resubTimer = setTimeout(() => {
    const healthy = S.pc && S.pc.connectionState === "connected";
    if (S.publisher && !healthy) subscribe();
  }, delayMs);
}

async function subscribe() {
  tearDownPeer();
  const publisherSessionId = S.publisher;
  const trackName = S.trackName;
  showScreen("live");
  setLive("Connecting to teacher's screen…", "warn");

  const pc = new RTCPeerConnection(RTC_CONFIG);
  S.pc = pc;

  pc.ontrack = (e) => {
    el("video").srcObject = e.streams[0] || new MediaStream([e.track]);
    setLive("Live", "live");
  };

  pc.onconnectionstatechange = () => {
    if (S.pc !== pc) return;
    if (pc.connectionState === "connected") setLive("Live", "live");
    if (pc.connectionState === "failed") {
      setLive("Connection interrupted. Reconnecting…", "warn");
      scheduleResubscribe(2000);
    }
    if (pc.connectionState === "disconnected") {
      setLive("Connection unstable. Reconnecting…", "warn");
      scheduleResubscribe(5000);
    }
  };

  try {
    const sub = await api("/api/sfu/subscribe", {
      method: "POST",
      body: { code: S.code, publisherSessionId, trackName },
    });
    await pc.setRemoteDescription(sub.sessionDescription);
    await pc.setLocalDescription(await pc.createAnswer());
    await waitForIce(pc);
    await api("/api/sfu/answer", {
      method: "POST",
      body: { code: S.code, sessionId: sub.sessionId, sdp: pc.localDescription.sdp },
    });
  } catch (err) {
    if (S.pc !== pc) return;
    setLive("Could not connect to the broadcast. Retrying…", "warn");
    scheduleResubscribe(3000);
  }
}

// ---------- fullscreen (user-initiated) ----------

el("fsBtn").addEventListener("click", () => {
  if (document.fullscreenElement) {
    document.exitFullscreen();
  } else {
    el("stage").requestFullscreen?.();
  }
});

document.addEventListener("fullscreenchange", () => {
  el("fsBtn").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
});

// ---------- startup ----------

(async function init() {
  let code = null;
  const fromUrl = new URLSearchParams(location.search).get("code");
  if (fromUrl) code = fromUrl;
  if (!code) {
    try {
      code = (await api("/api/classroom/active")).code;
    } catch {
      code = null;
    }
  }
  if (!code) code = localStorage.getItem("cb_code");

  if (code && (await joinByCode(code))) return;

  setConn("No classroom selected", "idle");
  showScreen("waiting");
})();
