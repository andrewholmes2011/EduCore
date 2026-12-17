// public/teacher.js

import {
  $,
  api,
  escapeHtml,
  makeBanner,
  makeLogger,
  connectSocket,
  waitForIceGathering,
} from "/common.js";

const banner = makeBanner($("#banner"));
const log = makeLogger($("#log"));

const state = {
  teacher: null,
  classrooms: [],
  classroom: null,
  socket: null,
  pc: null,
  stream: null,
  sessionId: null,
  trackName: null,
  live: false,
  viewers: 0,
  audio: false,
};

// ---------------------------------------------------------------- render

function render() {
  const btn = $("#share-toggle");

  $("#live-dot").classList.toggle("live", state.live);
  $("#live-label").textContent = state.live ? "Live" : "Not sharing";
  $("#viewer-count").textContent = String(state.viewers);
  $("#audio-label").textContent = state.audio ? "Audio on" : "Audio off";

  btn.disabled = !state.classroom;
  btn.textContent = state.live ? "Stop screen sharing" : "Start screen sharing";
  btn.classList.toggle("primary", !state.live);
  btn.classList.toggle("danger", state.live);

  const hint = $("#share-hint");
  if (!state.classroom) hint.textContent = "Select a classroom to begin.";
  else if (state.live) hint.textContent = `Broadcasting to ${state.classroom.name} (${state.classroom.code}).`;
  else hint.textContent = `Ready to broadcast to ${state.classroom.name} (${state.classroom.code}).`;

  $("#delete-classroom").disabled = !state.classroom;
}

// ---------------------------------------------------------------- auth

async function boot() {
  try {
    const me = await api("/api/auth/me");
    state.teacher = me.teacher;
  } catch {
    $("#login-view").classList.remove("hidden");
    $("#app-view").classList.add("hidden");
    return;
  }

  $("#who").textContent = state.teacher?.username ? `Signed in as ${state.teacher.username}` : "";
  $("#login-view").classList.add("hidden");
  $("#app-view").classList.remove("hidden");
  await loadClassrooms();
}

$("#login-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const res = await api("/api/auth/login", {
      method: "POST",
      body: { username: $("#username").value.trim(), password: $("#password").value },
    });
    state.teacher = res.teacher;
    banner(null);
    $("#who").textContent = `Signed in as ${state.teacher.username}`;
    $("#login-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    await loadClassrooms();
  } catch (err) {
    banner(err.message, true);
  }
});

// ---------------------------------------------------------------- classrooms

async function loadClassrooms() {
  const { classrooms } = await api("/api/classroom/mine");
  state.classrooms = classrooms || [];

  const select = $("#classroom-select");
  select.innerHTML = "";

  if (!state.classrooms.length) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No classrooms yet";
    select.appendChild(opt);
    state.classroom = null;
    render();
    return;
  }

  for (const c of state.classrooms) {
    const opt = document.createElement("option");
    opt.value = c.code;
    opt.textContent = `${c.name} — ${c.code}`;
    select.appendChild(opt);
  }

  const remembered = localStorage.getItem("educore.classroom");
  const pick = state.classrooms.find((c) => c.code === remembered) || state.classrooms[0];
  select.value = pick.code;
  await selectClassroom(pick.code);
}

async function selectClassroom(code) {
  const found = state.classrooms.find((c) => c.code === code);
  if (!found) return;

  if (state.live) await stopSharing();

  state.socket?.close();
  state.socket = null;

  state.classroom = found;
  state.viewers = 0;
  localStorage.setItem("educore.classroom", code);

  openSocket();
  await loadDevices();
  render();
  log(`Selected classroom ${found.code}`);
}

$("#classroom-select").addEventListener("change", (ev) => {
  selectClassroom(ev.target.value).catch((err) => banner(err.message, true));
});

$("#create-classroom").addEventListener("click", async () => {
  const name = $("#new-classroom").value.trim();
  if (!name) return;
  try {
    const created = await api("/api/classroom/create", { method: "POST", body: { name } });
    $("#new-classroom").value = "";
    await loadClassrooms();
    await selectClassroom(created.code);
    log(`Created classroom ${created.code}`);
  } catch (err) {
    banner(err.message, true);
  }
});

$("#delete-classroom").addEventListener("click", async () => {
  if (!state.classroom) return;
  const { code, name } = state.classroom;
  if (!confirm(`Delete "${name}" (${code})? Students will no longer be able to join.`)) return;

  try {
    if (state.live) await stopSharing();
    await api(`/api/classroom/${code}`, { method: "DELETE" });
    localStorage.removeItem("educore.classroom");
    log(`Deleted classroom ${code}`);
    await loadClassrooms();
  } catch (err) {
    banner(err.message, true);
  }
});

// ---------------------------------------------------------------- socket

function openSocket() {
  if (!state.classroom) return;

  state.socket = connectSocket(`/api/teacher/ws/${state.classroom.code}`, {
    onStatus(status, delay) {
      if (status === "open") banner(null);
      if (status === "retry") banner(`Reconnecting to the classroom… (retry in ${Math.round(delay / 1000)}s)`);
    },
    onOpen() {
      log("Classroom connection open");
      // Re-assert publisher status after any reconnect.
      if (state.live && state.sessionId) {
        state.socket.send({ type: "publishing", sessionId: state.sessionId });
      }
    },
    onMessage(msg) {
      if (msg.type !== "state") return;
      state.viewers = msg.viewers ?? 0;
      if (state.live && !msg.active && state.sessionId) {
        state.socket.send({ type: "publishing", sessionId: state.sessionId });
      }
      render();
    },
    onClose() {
      log("Classroom connection closed");
    },
  });
}

// ---------------------------------------------------------------- broadcasting

$("#share-toggle").addEventListener("click", () => {
  if (state.live) stopSharing().catch((err) => banner(err.message, true));
  else startSharing().catch((err) => banner(err.message, true));
});

async function startSharing() {
  if (!state.classroom) return;
  const code = state.classroom.code;

  banner(null);
  $("#share-toggle").disabled = true;

  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30 },
      audio: true,
    });
  } catch {
    // Picker dismissed — not an error.
    render();
    return;
  }

  state.stream = stream;
  state.audio = stream.getAudioTracks().length > 0;

  const videoTrack = stream.getVideoTracks()[0];
  videoTrack.addEventListener("ended", () => {
    log("Screen share ended by the browser");
    stopSharing().catch(() => {});
  });

  const pc = new RTCPeerConnection();
  state.pc = pc;

  const videoTransceiver = pc.addTransceiver(videoTrack, {
    direction: "sendonly",
    streams: [stream],
  });

  const audioTransceivers = stream.getAudioTracks().map((track) =>
    pc.addTransceiver(track, { direction: "sendonly", streams: [stream] }),
  );

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  // Non-trickle ICE: candidates must be in the SDP before it is posted.
  await waitForIceGathering(pc);

  let published;
  try {
    published = await api("/api/sfu/publish", {
      method: "POST",
      body: {
        code,
        sdp: pc.localDescription.sdp,
        mid: videoTransceiver.mid,
        audioMid: audioTransceivers[0]?.mid ?? undefined,
      },
    });
  } catch (err) {
    await teardownPeer();
    render();
    throw err;
  }

  await pc.setRemoteDescription(published.sessionDescription);

  state.sessionId = published.sessionId;
  state.trackName = published.trackName;

  try {
    await api("/api/broadcast/start", {
      method: "POST",
      body: { code, sessionId: published.sessionId, trackName: published.trackName },
    });
  } catch (err) {
    await teardownPeer();
    render();
    throw err;
  }

  state.live = true;
  state.socket?.send({ type: "publishing", sessionId: published.sessionId });
  log(`Broadcasting ${published.trackName} (session ${published.sessionId})`);
  render();
}

async function stopSharing() {
  if (state.live && state.classroom) {
    try {
      await api("/api/broadcast/stop", { method: "POST", body: { code: state.classroom.code } });
      log("Broadcast stopped");
    } catch (err) {
      log(`Stop failed: ${err.message}`);
    }
  }

  await teardownPeer();
  state.live = false;
  state.audio = false;
  state.sessionId = null;
  state.trackName = null;
  render();
}

async function teardownPeer() {
  if (state.pc) {
    try { state.pc.close(); } catch {}
    state.pc = null;
  }
  if (state.stream) {
    for (const t of state.stream.getTracks()) {
      try { t.stop(); } catch {}
    }
    state.stream = null;
  }
}

// ---------------------------------------------------------------- devices

async function loadDevices() {
  const tbody = $("#device-rows");
  try {
    const { devices } = await api("/api/devices");
    const mine = (devices || []).filter(
      (d) => !state.classroom || d.classroom_code === state.classroom.code,
    );

    if (!mine.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted">No devices registered.</td></tr>';
      return;
    }

    tbody.innerHTML = mine
      .map(
        (d) => `
        <tr>
          <td>${escapeHtml(d.display_name)}</td>
          <td>${escapeHtml(d.ip_address || "—")}</td>
          <td>${escapeHtml(d.last_seen || "—")}</td>
          <td><button data-id="${d.id}" data-excluded="${d.is_excluded ? "1" : "0"}">${d.is_excluded ? "Excluded" : "Allowed"}</button></td>
        </tr>`,
      )
      .join("");

    tbody.querySelectorAll("button[data-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const excluded = btn.dataset.excluded !== "1";
        try {
          await api(`/api/devices/${btn.dataset.id}/exclude`, {
            method: "POST",
            body: { excluded },
          });
          await loadDevices();
        } catch (err) {
          banner(err.message, true);
        }
      });
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="4" class="muted">${escapeHtml(err.message)}</td></tr>`;
  }
}

// ---------------------------------------------------------------- start

render();
boot().catch((err) => banner(err.message, true));
