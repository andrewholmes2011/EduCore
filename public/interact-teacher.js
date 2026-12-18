// Teacher controls for polls, raised hands, and the device roster.
// Uses its own WebSocket to the classroom's Durable Object, so teacher.js is not affected.

const $ = (id) => document.getElementById(id);
const I = {
  ws: null,
  code: null,
  retry: 0,
  timer: null,
  handsOn: false,
  audioOn: true,
  manage: false,
  last: null,
};

function currentCode() {
  return $("classSelect").value || null;
}

function send(obj) {
  if (I.ws && I.ws.readyState === WebSocket.OPEN) I.ws.send(JSON.stringify(obj));
}

// Enables or disables the buttons based on the classroom selected right now.
function syncButtons() {
  const hasClassroom = !!currentCode();
  $("startPollBtn").disabled = !hasClassroom;
  $("handsBtn").disabled = !hasClassroom;
  $("manageBtn").disabled = !hasClassroom;
  $("audioAllBtn").disabled = !hasClassroom;
  if (!hasClassroom) $("lowerHandsBtn").disabled = true;
}

function connectInteract() {
  clearTimeout(I.timer);
  const code = currentCode();
  if (I.ws) {
    I.ws.onclose = null;
    I.ws.close();
    I.ws = null;
  }
  I.code = code;
  syncButtons();
  if (!code) return;

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/api/teacher/ws/${code}`);
  I.ws = ws;
  ws.onopen = () => {
    I.retry = 0;
  };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "interact") render(msg);
  };
  ws.onclose = () => {
    if (I.ws !== ws) return;
    I.timer = setTimeout(connectInteract, Math.min(1000 * 2 ** I.retry, 10000));
    I.retry += 1;
  };
}

function render(s) {
  I.last = s;
  I.handsOn = !!s.handsOn;
  I.audioOn = s.audioOn !== false;

  $("handsBtn").textContent = s.handsOn ? "Disable hands" : "Enable hands";
  $("handsCount").textContent = `${s.handsRaised || 0} hand(s) raised`;
  $("lowerHandsBtn").disabled = !currentCode() || !(s.handsRaised > 0);
  $("audioAllBtn").textContent = I.audioOn ? "Disable Audio" : "Enable Audio";

  const p = s.poll;
  $("endPollBtn").disabled = !(p && p.open);
  $("clearPollBtn").disabled = !p;
  $("pollShare").checked = !!(p && p.shareResults);
  $("pollStatus").textContent = !p ? "No poll yet." : p.open ? `Open: ${p.question}` : `Closed: ${p.question}`;

  renderPollResults(p);
  renderRoster(s.roster || [], p);
}

function renderPollResults(p) {
  const box = $("pollResults");
  box.innerHTML = "";
  if (!p) return;

  const counts = p.counts || [];
  const total = p.total || 0;
  p.options.forEach((label, i) => {
    const n = counts[i] || 0;
    const pct = total ? Math.round((n / total) * 100) : 0;

    const row = document.createElement("div");
    row.className = "poll-row";
    const name = document.createElement("span");
    name.textContent = label;
    const bar = document.createElement("div");
    bar.className = "poll-bar";
    bar.style.width = `${pct}%`;
    const count = document.createElement("span");
    count.className = "poll-count";
    count.textContent = `${n} (${pct}%)`;
    row.append(name, bar, count);
    box.appendChild(row);
  });
}

// One row per connected device: short ID, its vote, and whether its hand is up.
// When "Manage Device" is on, each row also gets its own action buttons.
function renderRoster(devices, p) {
  const box = $("rosterList");
  box.innerHTML = "";
  if (devices.length === 0) {
    box.textContent = "No devices connected.";
    return;
  }
  for (const d of devices) {
    const parts = [];
    if (p) parts.push(d.voted ? `Voted ${d.voted}` : "Not voted");
    if (d.hand) parts.push("✋ Hand raised");
    if (d.audio === false) parts.push("🔇 Audio off");

    const row = document.createElement("div");
    row.className = "roster-row";
    if (I.manage) row.style.flexWrap = "wrap";

    const id = document.createElement("span");
    id.className = "roster-id";
    id.textContent = d.name ? `${d.name} (${d.device})` : d.device;

    const status = document.createElement("span");
    status.className = "roster-status";
    status.textContent = parts.join(" · ") || "Connected";

    row.append(id, status);
    if (I.manage) row.appendChild(deviceActions(d));
    box.appendChild(row);
  }
}

function deviceActions(d) {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;gap:4px;flex-wrap:wrap;margin-top:6px;width:100%";

  const mk = (label, fn, { danger = false, disabled = false } = {}) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `btn ${danger ? "danger" : "ghost"}`;
    b.style.cssText = "padding:3px 8px;font-size:12px";
    b.textContent = label;
    b.disabled = disabled;
    b.addEventListener("click", fn);
    return b;
  };

  wrap.appendChild(
    mk("Rename", () => {
      const name = prompt(`Nickname for ${d.name || d.device}`, d.name || "");
      if (name !== null) send({ type: "device:rename", device: d.device, name });
    }),
  );

  wrap.appendChild(
    mk("Lower hand", () => send({ type: "device:lower-hand", device: d.device }), { disabled: !d.hand }),
  );

  wrap.appendChild(
    mk(d.audio === false ? "Enable audio" : "Disable audio", () =>
      send({ type: "device:audio", device: d.device, enabled: d.audio === false }),
    ),
  );

  wrap.appendChild(
    mk("Change classroom", () => {
      const code = prompt(`Move ${d.name || d.device} to classroom code:`);
      if (code) send({ type: "device:move", device: d.device, code: code.trim().toUpperCase() });
    }),
  );

  wrap.appendChild(
    mk(
      "Disconnect",
      () => {
        if (confirm(`Disconnect ${d.name || d.device}?`)) {
          send({ type: "device:disconnect", device: d.device });
        }
      },
      { danger: true },
    ),
  );

  return wrap;
}

// ---------- poll controls ----------

$("startPollBtn").addEventListener("click", () => {
  $("pollError").textContent = "";
  const question = $("pollQuestion").value.trim();
  const options = $("pollOptions").value.split(",").map((s) => s.trim()).filter(Boolean);
  if (!currentCode()) return ($("pollError").textContent = "Select a classroom first.");
  if (!question) return ($("pollError").textContent = "Type a question first.");
  if (options.length < 2 || options.length > 10) return ($("pollError").textContent = "Enter 2 to 10 options.");
  if (options.some((o) => o.length > 12)) return ($("pollError").textContent = "Each option must be 12 characters or fewer.");
  send({ type: "poll:start", question, options, shareResults: $("pollShare").checked });
  $("pollQuestion").value = "";
});

$("endPollBtn").addEventListener("click", () => send({ type: "poll:end" }));
$("clearPollBtn").addEventListener("click", () => send({ type: "poll:clear" }));

$("pollShare").addEventListener("change", (e) => {
  send({ type: "poll:share", shareResults: e.target.checked });
});

// ---------- raised hands ----------

$("handsBtn").addEventListener("click", () => send({ type: "hands:enable", on: !I.handsOn }));
$("lowerHandsBtn").addEventListener("click", () => send({ type: "hands:lower" }));

// ---------- manage device + audio ----------

$("manageBtn").addEventListener("click", () => {
  I.manage = !I.manage;
  $("manageBtn").textContent = I.manage ? "Done" : "Manage Device";
  if (I.last) render(I.last);
});

$("audioAllBtn").addEventListener("click", () => {
  send({ type: "audio:global", enabled: !I.audioOn });
});

// ---------- keep the connection alive and follow classroom changes ----------

setInterval(() => {
  if (I.ws && I.ws.readyState === WebSocket.OPEN) I.ws.send("ping");
}, 25000);

setInterval(() => {
  if (currentCode() !== I.code) connectInteract();
  else syncButtons();
}, 1000);

connectInteract();
