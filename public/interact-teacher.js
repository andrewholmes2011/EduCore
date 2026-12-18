// Teacher controls for polls and raised hands.
// Uses its own WebSocket to the classroom's Durable Object, so teacher.js is not affected.

const $ = (id) => document.getElementById(id);
const I = { ws: null, code: null, retry: 0, timer: null, handsOn: false };

function send(obj) {
  if (I.ws && I.ws.readyState === WebSocket.OPEN) I.ws.send(JSON.stringify(obj));
}

function connectInteract() {
  clearTimeout(I.timer);
  const code = $("classSelect").value || null;
  if (I.ws) {
    I.ws.onclose = null;
    I.ws.close();
    I.ws = null;
  }
  I.code = code;
  for (const id of ["startPollBtn", "handsBtn", "lowerHandsBtn"]) $(id).disabled = !code;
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
  I.handsOn = !!s.handsOn;
  $("handsBtn").textContent = s.handsOn ? "Disable hands" : "Enable hands";
  $("handsCount").textContent = `${s.handsRaised || 0} hand(s) raised`;
  $("lowerHandsBtn").disabled = !I.code || !(s.handsRaised > 0);

  const p = s.poll;
  $("endPollBtn").disabled = !(p && p.open);
  $("pollShare").checked = !!(p && p.shareResults);
  $("pollStatus").textContent = !p ? "No poll yet." : p.open ? `Open: ${p.question}` : `Closed: ${p.question}`;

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

// ---------- poll controls ----------

$("startPollBtn").addEventListener("click", () => {
  $("pollError").textContent = "";
  const question = $("pollQuestion").value.trim();
  const options = $("pollOptions").value.split(",").map((s) => s.trim()).filter(Boolean);
  if (!question) return ($("pollError").textContent = "Type a question first.");
  if (options.length < 2 || options.length > 10) return ($("pollError").textContent = "Enter 2 to 10 options.");
  if (options.some((o) => o.length > 12)) return ($("pollError").textContent = "Each option must be 12 characters or fewer.");
  send({ type: "poll:start", question, options, shareResults: $("pollShare").checked });
  $("pollQuestion").value = "";
});

$("endPollBtn").addEventListener("click", () => send({ type: "poll:end" }));

$("pollShare").addEventListener("change", (e) => {
  send({ type: "poll:share", shareResults: e.target.checked });
});

// ---------- raised hands ----------

$("handsBtn").addEventListener("click", () => send({ type: "hands:enable", on: !I.handsOn }));
$("lowerHandsBtn").addEventListener("click", () => send({ type: "hands:lower" }));

// ---------- keep the connection alive and follow classroom changes ----------

setInterval(() => {
  if (I.ws && I.ws.readyState === WebSocket.OPEN) I.ws.send("ping");
}, 25000);

setInterval(() => {
  if (($("classSelect").value || null) !== I.code) connectInteract();
}, 1000);

connectInteract();