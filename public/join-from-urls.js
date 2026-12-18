const CODE_RE = /^[A-Z2-9]{6}$/;

function codeFromUrl() {
  const m = location.pathname.match(/^\/join=?\/?([A-Za-z2-9]{6})\/?$/);
  return m ? m[1].toUpperCase() : null;
}

function browserId() {
  let id = localStorage.getItem("bid");
  if (!id || !/^[\w-]{8,64}$/.test(id)) {
    id = crypto.randomUUID();
    localStorage.setItem("bid", id);
  }
  return id;
}

export async function autoJoinFromUrl({ video, status } = {}) {
  const code = codeFromUrl();
  if (!code) return false;

  history.replaceState({}, "", "/"); // so a refresh doesn't re-join

  const roomRes = await fetch(`/api/classroom/${code}`);
  if (!roomRes.ok) return setStatus(status, "Classroom not found"), false;
  const room = await roomRes.json();

  // Viewer socket. The DO sends {type:"state", active, sessionId, trackName,
  // audioTrackName, forceFullscreen, viewers} as the first message.
  const ws = new WebSocket(
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}` +
    `/api/classroom/${code}/ws?bid=${encodeURIComponent(browserId())}`
  );

  const state = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("No room state received")), 10000);
    ws.addEventListener("message", (e) => {
      let msg; try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === "state") { clearTimeout(timer); resolve(msg); }
    });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Socket failed")); });
  });

  if (!state.active) return setStatus(status, "The teacher hasn't started sharing yet"), false;

  // Subscribe to the publisher's tracks
  const pc = new RTCPeerConnection();
  pc.ontrack = (e) => { if (video && e.streams[0]) video.srcObject = e.streams[0]; };

  const subRes = await fetch("/api/sfu/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code,
      publisherSessionId: state.sessionId,
      trackName: state.trackName,
      audioTrackName: state.audioTrackName,
    }),
  });
  if (!subRes.ok) return setStatus(status, `Could not join (${subRes.status})`), false;
  const { sessionId, sessionDescription } = await subRes.json();

  await pc.setRemoteDescription(sessionDescription);
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  await fetch("/api/sfu/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, sessionId, sdp: answer.sdp }),
  });

  setStatus(status, `Joined ${room.name}`);
  return true;
}

function setStatus(el, text) { if (el) el.textContent = text; }
