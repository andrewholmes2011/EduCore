// public/teacher.js

const $ = (sel) => document.querySelector(sel);

const state = {
  teacher: null,
  classrooms: [],
  classroom: null,
  ws: null,
  wsRetry: 0,
  wsClosedByUs: false,
  pc: null,
  stream: null,
  sessionId: null,
  trackName: null,
  live: false,
  viewers: 0,
};

// ---------------------------------------------------------------- utilities

function log(line) {
  const el = $("#log");
  if (!el) return;
  const time = new Date().toLocaleTimeString();
  el.textContent += `[${time}] ${line}\n`;
  el.scrollTop = el.scrollHeight;
}

function banner(text, isError = false) {
  const el = $("#banner");
  if (!text) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = text;
  el.classList.toggle("error", isError);
  el.classList.remove("hidden");
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function render() {
  const dot = $("#live-dot");
  const label = $("#live-label");
  const btn = $("#share-toggle");
  const hint = $("#share-hint");

  dot.classList.toggle("live", state.live);
  label.textContent = state.live ? "Live" : "Not sharing";
  $("#viewer-count").textContent = String(state.viewers);

  btn.disabled = !state.classroom || (!state.live && !state.stream);
  btn.textContent = state.live ? "Stop screen sharing" : "Start screen sharing";
  btn.classList.toggle("primary", !state.live);
  btn.classList.toggle("danger", state.live);

  if (!state.classroom) hint.textContent = "Select a classroom to begin.";
  else if (state.live) hint.textContent = `Broadcasting to classroom ${state.classroom.code}.`;
  else hint.textContent = `Ready to broadcast to ${state.classroom.name} (${state.classroom.code}).`;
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
  $("#login-view").classList.add("hidden");
  $("#app-view").classList.remove("hidden");
  await loadClassrooms();
}

$("#login-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const body = {
      username: $("#username").value.trim(),
      password: $("#password").value,
    };
    const res = await api("/api/auth/login", { method: "POST", body });
    state.teacher = res.teacher;
    banner(null);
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
    opt.textContent = "No classrooms yet";
    opt.value = "";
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

  state.classroom = found;
  localStorage.setItem("educore.classroom", code);
  state.viewers = 0;

  connectWs();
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

// ---------------------------------------------------------------- websocket

function connectWs() {
  if (!state.classroom) return;

  if (state.ws) {
    state.wsClosedByUs = true;
    try { state.ws.close(); } catch {}
    state.ws = null;
  }

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const url = `${proto}://${location.host}/api/teacher/ws/${state.classroom.code}`;
  const ws = new WebSocket(url);
  state.ws = ws;
  state.wsClosedByUs = false;

  ws.onopen = () => {
    state.wsRetry = 0;
    banner(null);
    log("Classroom connection open");
    // Re-assert publisher status after any reconnect.
    if (state.live && state.sessionId) {
      ws.send(JSON.stringify({ type: "publishing", sessionId: state.sessionId }));
    }
  };

  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }

    if (msg.type === "state") {
      state.viewers = msg.viewers ?? 0;
      // The room no longer thinks we are live — re-assert rather than give up.
      if (state.live && !msg.active && state.sessionId) {
        ws.send(JSON.stringify({ type: "publishing", sessionId: state.sessionId }));
      }
      render();
      return;
    }

    if (msg.type === "pong") return;
  };

  ws.onclose = () => {
    if (state.ws !== ws || state.wsClosedByUs) return;
    const delay = Math.min(1000 * 2 ** state.wsRetry++, 10000);
    banner(`Reconnecting to the classroom… (retry in ${Math.round(delay / 1000)}s)`);
    log(`Classroom connection closed — retrying in ${delay}ms`);
    setTimeout(connectWs, delay);
  };

  ws.onerror = () => {
    try { ws.close(); } catch {}
  };
}

// Keepalive — the Durable Object answers {"type":"ping"} with {"type":"pong"}.
setInterval(() => {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: "ping" }));
  }
}, 20000);

function sendWs(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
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
      audio: false,
    });
  } catch {
    // User cancelled the picker — not an error.
    render();
    return;
  }

  state.stream = stream;
  const track = stream.getVideoTracks()[0];
  track.addEventListener("ended", () => {
    log("Screen share ended by the browser");
    stopSharing().catch(() => {});
  });

  const pc = new RTCPeerConnection();
  state.pc = pc;

  const transceiver = pc.addTransceiver(track, { direction: "sendonly", streams: [stream] });

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  let published;
  try {
    published = await api("/api/sfu/publish", {
      method: "POST",
      body: { code, sdp: pc.localDescription.sdp, mid: transceiver.mid },
    });
  } catch (err) {
    await teardownPeer();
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
    throw err;
  }

  state.live = true;
  sendWs({ type: "publishing", sessionId: published.sessionId });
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

    tbody.innerHTML = "";
    for (const d of mine) {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${escapeHtml(d.display_name)}</td>
        <td>${escapeHtml(d.ip_address || "—")}</td>
        <td>${escapeHtml(d.last_seen || "—")}</td>
        <td><button data-id="${d.id}" data-excluded="${d.is_excluded ? "1" : "0"}">${d.is_excluded ? "Excluded" : "Allowed"}</button></td>
      `;
      tbody.appendChild(tr);
    }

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

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

// ---------------------------------------------------------------- start

render();
boot().catch((err) => banner(err.message, true));
