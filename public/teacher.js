// Teacher dashboard. Screen and optional system audio come from getDisplayMedia.

const el = (id) => document.getElementById(id);

const S = {
  code: null,
  stream: null,
  pc: null,
  sessionId: null,
  ws: null,
  wsRetry: 0,
  wsTimer: null,
  force: false,
};

function showError(msg) {
  el("errorBox").textContent = msg || "";
}

function setBadge(text, kind) {
  el("statusBadge").textContent = text;
  el("statusBadge").className = `badge ${kind}`;
}

function showView(loggedIn) {
  el("loginView").classList.toggle("hidden", loggedIn);
  el("dashView").classList.toggle("hidden", !loggedIn);
  el("logoutBtn").classList.toggle("hidden", !loggedIn);
}

function renderForceButton() {
  el("forceBtn").textContent = S.force ? "Disable Forced Screen" : "Enable Forced Screen";
  el("forceBtn").disabled = !S.code;
}

// ---------- auth ----------

async function init() {
  try {
    await api("/api/auth/me");
    showView(true);
    await loadClassrooms();
  } catch {
    showView(false);
  }
}

el("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  el("loginError").textContent = "";
  try {
    await api("/api/auth/login", {
      method: "POST",
      body: { username: el("username").value.trim(), password: el("password").value },
    });
    el("password").value = "";
    showView(true);
    await loadClassrooms();
  } catch (err) {
    el("loginError").textContent = err.message;
  }
});

el("logoutBtn").addEventListener("click", async () => {
  await stopBroadcast();
  await api("/api/auth/logout", { method: "POST" }).catch(() => {});
  location.reload();
});

// ---------- classrooms ----------

async function loadClassrooms() {
  const { classrooms } = await api("/api/classroom/mine");
  const sel = el("classSelect");
  sel.innerHTML = "";
  for (const c of classrooms) sel.append(new Option(`${c.name} (${c.code})`, c.code));
  if (classrooms.length === 0) {
    selectClassroom(null);
  } else {
    selectClassroom(sel.value);
  }
}

function selectClassroom(code) {
  S.code = code;
  el("accessCode").textContent = code ?? "—";
  el("startBtn").disabled = !code;
  el("deleteBtn").disabled = !code;
  renderForceButton();
  connectTeacherSocket();
}

el("classSelect").addEventListener("change", (e) => {
  if (S.stream) {
    showError("Stop the current broadcast before switching classrooms.");
    e.target.value = S.code;
    return;
  }
  selectClassroom(e.target.value);
});

el("createBtn").addEventListener("click", async () => {
  showError("");
  const name = el("newClassName").value.trim();
  if (!name) return showError("Enter a classroom name first.");
  try {
    await api("/api/classroom/create", { method: "POST", body: { name } });
    el("newClassName").value = "";
    await loadClassrooms();
  } catch (err) {
    showError(err.message);
  }
});

el("deleteBtn").addEventListener("click", async () => {
  if (!S.code) return;
  if (S.stream) return showError("Stop the broadcast before deleting this classroom.");
  const label = el("classSelect").selectedOptions[0]?.textContent || S.code;
  if (!confirm(`Delete ${label}? Students will lose access, and this cannot be undone.`)) return;
  try {
    await api("/api/classroom/delete", { method: "POST", body: { code: S.code } });
    await loadClassrooms();
  } catch (err) {
    showError(err.message);
  }
});

// ---------- forced full screen toggle ----------

el("forceBtn").addEventListener("click", async () => {
  if (!S.code) return;
  showError("");
  try {
    await api("/api/broadcast/force", {
      method: "POST",
      body: { code: S.code, enabled: !S.force },
    });
    // The server pushes the new state to all connected teacher and student sockets.
  } catch (err) {
    showError(err.message);
  }
});

// ---------- teacher websocket: viewer count, status, publisher heartbeat ----------

function connectTeacherSocket() {
  clearTimeout(S.wsTimer);
  if (S.ws) {
    S.ws.onclose = null;
    S.ws.close();
    S.ws = null;
  }
  if (!S.code) return;

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/api/teacher/ws/${S.code}`);
  S.ws = ws;

  ws.onopen = () => {
    S.wsRetry = 0;
    if (S.sessionId) sendPublishing();
  };

  ws.onmessage = (e) => {
    const s = JSON.parse(e.data);
    S.force = !!s.forceFullscreen;
    if (s.type === "interact") return; // ← ADD THIS LINE
    renderForceButton();
    el("viewerCount").textContent = `${s.viewers} ${s.viewers === 1 ? "viewer" : "viewers"}`;
    if (S.stream) return;
    if (s.active) {
      setBadge("Another broadcast is still active. It will end shortly.", "warn");
      el("startBtn").disabled = true;
    } else {
      setBadge("Not broadcasting", "idle");
      el("startBtn").disabled = !S.code;
    }
  };

  ws.onclose = () => {
    if (S.code !== null && S.ws === ws) {
      const delay = Math.min(1000 * 2 ** S.wsRetry, 10000);
      S.wsRetry += 1;
      S.wsTimer = setTimeout(connectTeacherSocket, delay);
    }
  };
}

function sendPublishing() {
  if (S.ws && S.ws.readyState === WebSocket.OPEN && S.sessionId) {
    S.ws.send(JSON.stringify({ type: "publishing", sessionId: S.sessionId }));
  }
}

// ---------- broadcast ----------

async function startBroadcast() {
  showError("");
  if (!S.code) return;

  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: 1920, max: 1920 },
        height: { ideal: 1080, max: 1080 },
        frameRate: { ideal: 30, max: 30 },
      },
      audio: true,
    });
  } catch {
    showError("Screen selection was cancelled or blocked by the browser.");
    return;
  }

  el("startBtn").disabled = true;
  setBadge("Starting…", "warn");

  const videoTrack = stream.getVideoTracks()[0];
  videoTrack.contentHint = "detail";
  videoTrack.onended = () => stopBroadcast();

  const audioTrack = stream.getAudioTracks()[0] || null;
  if (!audioTrack) {
    showError("No sound is being shared. To include sound, start again and tick 'Share audio' in the picker.");
  }

  let pc = null;
  try {
    pc = new RTCPeerConnection(RTC_CONFIG);
    const videoTx = pc.addTransceiver(videoTrack, { direction: "sendonly", streams: [stream] });
    const audioTx = audioTrack ? pc.addTransceiver(audioTrack, { direction: "sendonly", streams: [stream] }) : null;

    await pc.setLocalDescription(await pc.createOffer());
    await waitForIce(pc);

    // Quality settings: sharp text and clear audio, with high send priority.
    await applySenderSettings(videoTx, 8_000_000, "maintain-resolution");
    if (audioTx) await applySenderSettings(audioTx, 128_000, "maintain-framerate");

    const pub = await api("/api/sfu/publish", {
      method: "POST",
      body: {
        code: S.code,
        sdp: pc.localDescription.sdp,
        mids: { video: videoTx.mid, audio: audioTx ? audioTx.mid : null },
      },
    });
    await pc.setRemoteDescription(pub.sessionDescription);

    await api("/api/broadcast/start", {
      method: "POST",
      body: {
        code: S.code,
        sessionId: pub.sessionId,
        trackName: pub.trackName,
        audioTrackName: pub.audioTrackName ?? null,
      },
    });

    S.pc = pc;
    S.stream = stream;
    S.sessionId = pub.sessionId;
    sendPublishing();

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") {
        showError("The connection to the classroom server was lost. Click Start screen sharing to resume.");
        stopBroadcast();
      }
    };

    el("preview").srcObject = stream;
    setBadge("Live", "live");
    el("stopBtn").disabled = false;
  } catch (err) {
    if (pc) pc.close();
    stream.getTracks().forEach((t) => t.stop());
    showError(err.message || "Could not start the broadcast.");
    setBadge("Not broadcasting", "idle");
    el("startBtn").disabled = !S.code;
  }
}

// Ask the browser to use H.264 for this sender when it's available.
function preferCodec(transceiver, mimeSubtype) {
  if (!transceiver.setCodecPreferences || !RTCRtpSender.getCapabilities) return;
  const caps = RTCRtpSender.getCapabilities("video");
  if (!caps) return;
  const want = `video/${mimeSubtype}`.toLowerCase();
  const preferred = caps.codecs.filter((c) => c.mimeType.toLowerCase() === want);
  const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== want);
  if (preferred.length === 0) return;
  try {
    transceiver.setCodecPreferences([...preferred, ...rest]);
  } catch {
    // Browser refused the preference; keep the default codec.
  }
}
// Sets bitrate and send priority on one outgoing stream. Runs after negotiation,
// when the browser has created the encoder parameters.
async function applySenderSettings(transceiver, maxBitrate, degradation) {
  const sender = transceiver.sender;
  const params = sender.getParameters();
  if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
  params.encodings[0].maxBitrate = maxBitrate;
  params.encodings[0].scaleResolutionDownBy = 1;
  params.encodings[0].maxFramerate = 60;
  params.encodings[0].priority = "high";
  params.encodings[0].networkPriority = "high";
  params.degradationPreference = degradation;
  await sender.setParameters(params).catch(() => {});
}

async function stopBroadcast() {
  const hadBroadcast = !!(S.stream || S.pc);
  if (S.stream) S.stream.getTracks().forEach((t) => t.stop());
  if (S.pc) S.pc.close();
  S.stream = null;
  S.pc = null;
  S.sessionId = null;
  el("preview").srcObject = null;

  if (hadBroadcast && S.code) {
    await api("/api/broadcast/stop", { method: "POST", body: { code: S.code } }).catch(() => {});
  }
  setBadge("Not broadcasting", "idle");
  el("startBtn").disabled = !S.code;
  el("stopBtn").disabled = true;
}

el("startBtn").addEventListener("click", startBroadcast);
el("stopBtn").addEventListener("click", stopBroadcast);

// ---------- preview full screen (user-initiated) ----------

el("fullscreenBtn").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else el("previewStage").requestFullscreen?.();
});

document.addEventListener("fullscreenchange", () => {
  el("fullscreenBtn").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
});

init();
