// Student viewer. Viewers only watch. Nothing here sends input to the teacher's computer.
// Forced full screen is a visible banner the student clicks; it does not block input.

const el = (id) => document.getElementById(id);

const S = {
  code: null,
  ws: null,
  wsRetry: 0,
  wsTimer: null,
  pingTimer: null,
  pc: null,
  media: null,
  publisher: null,
  trackName: null,
  audioTrackName: null,
  force: false,
  soundOn: false,
  audioAllowed: true,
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

function updateForceBanner() {
  const show = S.force && !document.fullscreenElement;
  el("forceBanner").classList.toggle("hidden", !show);
}

// The teacher can switch audio off for everyone, or for this device only.
function setAudioAllowed(allowed) {
  S.audioAllowed = allowed;
  el("video").muted = !(S.soundOn && S.audioAllowed);
  el("soundBtn").disabled = !allowed;
  el("soundBtn").textContent = allowed
    ? S.soundOn
      ? "Mute"
      : "Turn on sound"
    : "Audio disabled by teacher";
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
    S.pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 25000);
  };

  ws.onmessage = (e) => {
    if (e.data === "pong") return;
    const msg = JSON.parse(e.data);

    if (msg.type === "interact") return; // poll and hands messages are handled by interact-student.js

    if (msg.type === "audio") {
      setAudioAllowed(!!msg.enabled);
      return;
    }

    if (msg.type === "move") {
      // The teacher moved this device to another classroom.
      location.href = "/join=" + msg.code;
      return;
    }

    if (msg.type !== "state") return; // only broadcast status changes the screen
    handleState(msg);
  };

  ws.onclose = (e) => {
    clearInterval(S.pingTimer);

    if (e.code === 4001) {
      // Removed by the teacher: stop reconnecting and go back to the waiting screen.
      tearDownPeer();
      S.publisher = null;
      S.trackName = null;
      S.audioTrackName = null;
      setConn("Disconnected", "warn");
      showScreen("waiting");
      showNotice("Your teacher disconnected this device. Ask them to let you back in.");
      return;
    }

    setConn("Reconnecting…", "warn");
    const delay = Math.min(1000 * 2 ** S.wsRetry, 10000);
    S.wsRetry += 1;
    S.wsTimer = setTimeout(connect, delay);
  };
}

function handleState(s) {
  S.force = !!s.forceFullscreen;
  updateForceBanner();

  if (!s.active) {
    if (S.publisher) {
      tearDownPeer();
      S.publisher = null;
      S.trackName = null;
      S.audioTrackName = null;
      showNotice("The teacher has ended the broadcast. You are back on the waiting screen.");
    }
    showScreen("waiting");
    return;
  }

  if (s.sessionId === S.publisher && S.pc && S.pc.connectionState === "connected") return;

  S.publisher = s.sessionId;
  S.trackName = s.trackName;
  S.audioTrackName = s.audioTrackName;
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
  S.media = null;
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
  const audioTrackName = S.audioTrackName;
  showScreen("live");
  setLive("Connecting to teacher's screen…", "warn");

  const pc = new RTCPeerConnection(RTC_CONFIG);
  S.pc = pc;
  S.media = new MediaStream();
  el("video").srcObject = S.media;
  el("video").muted = !(S.soundOn && S.audioAllowed);

  pc.ontrack = (e) => {
    // Play frames as they arrive instead of buffering them to smooth out jitter.
    // Lowest delay; on a poor connection the picture may stutter more.
    if ("jitterBufferTarget" in e.receiver) e.receiver.jitterBufferTarget = 0;
    S.media.addTrack(e.track);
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
      body: { code: S.code, publisherSessionId, trackName, audioTrackName },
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

// ---------- sound (browsers block audio until the student clicks) ----------

el("soundBtn").addEventListener("click", async () => {
  if (!S.audioAllowed) return;
  S.soundOn = !S.soundOn;
  el("video").muted = !(S.soundOn && S.audioAllowed);
  el("soundBtn").textContent = S.soundOn ? "Mute" : "Turn on sound";
  if (S.soundOn) el("video").play().catch(() => {});
});

// ---------- full screen (always user-initiated; Escape still exits) ----------

function enterFullScreen() {
  const target = document.documentElement;
  if (!document.fullscreenElement) target.requestFullscreen?.().catch(() => {});
}

el("forceEnterBtn").addEventListener("click", enterFullScreen);

el("fsBtn").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else enterFullScreen();
});

document.addEventListener("fullscreenchange", () => {
  el("fsBtn").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
  updateForceBanner();
});

// ---------- startup ----------
// Students always type the classroom code. Nothing is saved or auto-joined.
setConn("Enter classroom code", "idle");
showScreen("waiting");

// ---- auto-join from /join=CODE ----
(function () {
  const m = location.pathname.match(/^\/join=?\/?([A-Za-z2-9]{6})\/?$/);
  if (!m) return;
  const code = m[1].toUpperCase();

  function attempt(tries = 0) {
    const input =
      document.querySelector("#codeInput, #code, #classCode, #joinCode") ||
      [...document.querySelectorAll("input")].find((el) =>
        /code/i.test((el.placeholder || "") + (el.name || "") + (el.id || "")),
      );

    if (!input) {
      if (tries < 20) return setTimeout(() => attempt(tries + 1), 100);
      return console.warn("[autojoin] code input not found");
    }

    input.focus();
    input.value = code;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));

    const form = input.closest("form");
    if (form) {
      form.requestSubmit
        ? form.requestSubmit()
        : form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    } else {
      const btn =
        document.querySelector("#joinBtn, #joinButton, #connectBtn") ||
        [...document.querySelectorAll("button")].find((b) => /join|connect|watch/i.test(b.textContent || ""));
      if (btn) btn.click();
      else console.warn("[autojoin] no join button found");
    }

    history.replaceState({}, "", "/");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => attempt());
  } else {
    attempt();
  }
})();
