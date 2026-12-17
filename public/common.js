// Shared helpers for teacher and student pages.

const RTC_CONFIG = {
  iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }],
};

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// The Realtime SFU needs complete SDP, so wait for ICE gathering (with a timeout).
function waitForIce(pc, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const done = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const finish = () => {
      pc.removeEventListener("icegatheringstatechange", done);
      clearTimeout(timer);
      resolve();
    };
    pc.addEventListener("icegatheringstatechange", done);
    const timer = setTimeout(finish, timeoutMs);
  });
}
