// public/student.js

import {
  $,
  api,
  makeBanner,
  connectSocket,
  waitForIceGathering,
  CODE_RE,
} from "/common.js";

const banner = makeBanner($("#banner"));

const state = {
  code: null,
  classroom: null,
  socket: null,
  pc: null,
  subscribedSessionId: null,
  active: false,
};

// ---------------------------------------------------------------- UI helpers

function placeholder(text) {
  $("#placeholder-text").textContent = text;
  $("#placeholder").classList.remove("hidden");
}

function hidePlaceholder() {
  $("#placeholder").classList.add("hidden");
}

function teardownPeer() {
  if (state.pc) {
    try { state.pc.close(); } catch {}
    state.pc = null;
  }
  const video = $("#video");
  if (video) video.srcObject = null;
}

// ---------------------------------------------------------------- join / leave

async function join() {
  const code = $("#code").value.trim().toUpperCase();
  if (!CODE_RE.test(code)) {
    banner("That code doesn't look right — it should be six characters.", true);
    return;
  }

  banner(null);
  $("#join-btn").disabled = true;

  try {
    const room = await api(`/api/classroom/${code}/join`, { method: "POST", body: {} });

    state.code = code;
    state.classroom = room;

    $("#classroom-name").textContent = room.name ?? "Classroom";
    $("#classroom-code").textContent = code;
    $("#join-view").classList.add("hidden");
    $("#viewer-view").classList.remove("hidden");

    // Counts as a user gesture, which unlocks autoplay.
    $("#video").play().catch(() => {});

    openSocket();
  } catch (err) {
    $("#join-btn").disabled = false;
    throw err;
  }
}

function leave() {
  teardownPeer();
  state.socket?.close();
  state.socket = null;
  state.code = null;
  state.classroom = null;
  state.active = false;
  state.subscribedSessionId = null;

  $("#viewer-view").classList.add("hidden");
  $("#join-view").classList.remove("hidden");
  $("#join-btn").disabled = false;
  placeholder("Waiting for teacher to start screen sharing");
}

$("#join-btn").addEventListener("click", () => join().catch((err) => banner(err.message, true)));
$("#code").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") join().catch((err) => banner(err.message, true));
});
$("#leave-btn").addEventListener("click", leave);

// ---------------------------------------------------------------- socket

function openSocket() {
  if (!state.code) return;

  state.socket = connectSocket(`/api/classroom/${state.code}/ws`, {
    onStatus(status, delay) {
      if (status === "open") banner(null);
      if (status === "retry") banner(`Reconnecting… (retry in ${Math.round(delay / 1000)}s)`);
    },
    onMessage(msg) {
      if (msg.type === "state") handleState(msg);
    },
  });
}

// ---------------------------------------------------------------- state -> subscribe

function handleState(msg) {
  state.active = !!msg.active;

  if (!msg.active) {
    teardownPeer();
    state.subscribedSessionId = null;
    placeholder("Waiting for teacher to start screen sharing");
    return;
  }

  if (!msg.sessionId || !msg.trackName) return;
  if (state.subscribedSessionId === msg.sessionId) return;

  placeholder("Connecting to the screen share…");
  subscribe(msg.sessionId, msg.trackName).catch((err) => {
    banner(err.message, true);
    placeholder("Waiting for teacher to start screen sharing");
  });
}

async function subscribe(publisherSessionId, trackName) {
  teardownPeer();
  state.subscribedSessionId = publisherSessionId;

  const pc = new RTCPeerConnection();
  state.pc = pc;

  pc.addTransceiver("video", { direction: "recvonly" });
  pc.addTransceiver("audio", { direction: "recvonly" });

  let gotTrack = false;
  const watchdog = setTimeout(() => {
    if (!gotTrack) {
      placeholder("Connected, but no video arrived. Ask your teacher to restart screen sharing.");
    }
  }, 12000);

  pc.ontrack = (ev) => {
    gotTrack = true;
    clearTimeout(watchdog);
    const video = $("#video");
    video.srcObject = ev.streams[0] ?? new MediaStream([ev.track]);
    video.play().catch(() => {});
    hidePlaceholder();
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
      // Force a fresh subscribe on the next state push.
      state.subscribedSessionId = null;
    }
  };

  const sub = await api("/api/sfu/subscribe", {
    method: "POST",
    body: { code: state.code, publisherSessionId, trackName },
  });

  await pc.setRemoteDescription(sub.sessionDescription);

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  // Non-trickle ICE: candidates must be in the SDP before it is posted.
  await waitForIceGathering(pc);

  await api("/api/sfu/answer", {
    method: "POST",
    body: { code: state.code, sessionId: sub.sessionId, sdp: pc.localDescription.sdp },
  });

  if (sub.requiresImmediateRenegotiation) {
    console.warn("SFU requested immediate renegotiation");
  }
}
