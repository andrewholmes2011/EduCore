// Student polls and raised hands. Uses its own WebSocket once the student has joined.
// Each browser gets a random ID, so one browser can vote once and raise one hand.
// Results are shown only when the teacher allows it.

const $q = (id) => document.getElementById(id);
const Q = { ws: null, code: null, retry: 0, timer: null, handsOn: false, myHand: false, myVote: null };

// A random ID kept on this browser. It identifies the browser for voting and hands.
function browserId() {
  let id = localStorage.getItem("cb_bid");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("cb_bid", id);
  }
  return id;
}

function sendStudent(obj) {
  if (Q.ws && Q.ws.readyState === WebSocket.OPEN) Q.ws.send(JSON.stringify(obj));
}

function currentStudentCode() {
  return (typeof S !== "undefined" && S.code) || null;
}

function connectStudentInteract() {
  clearTimeout(Q.timer);
  const code = currentStudentCode();
  if (Q.ws) {
    Q.ws.onclose = null;
    Q.ws.close();
    Q.ws = null;
  }
  Q.code = code;
  if (!code) return;

  const proto = location.protocol === "https:" ? "wss" : "ws";
  const url = `${proto}://${location.host}/api/classroom/${code}/ws?bid=${encodeURIComponent(browserId())}`;
  const ws = new WebSocket(url);
  Q.ws = ws;
  ws.onopen = () => {
    Q.retry = 0;
  };
  ws.onmessage = (e) => {
    if (e.data === "pong") return;
    const msg = JSON.parse(e.data);
    if (msg.type === "interact") renderStudent(msg);
  };
  ws.onclose = () => {
    if (Q.ws !== ws) return;
    Q.timer = setTimeout(connectStudentInteract, Math.min(1000 * 2 ** Q.retry, 10000));
    Q.retry += 1;
  };
}

function renderStudent(msg) {
  const p = msg.poll;
  Q.handsOn = !!msg.handsOn;
  Q.myHand = !!msg.myHand;
  Q.myVote = msg.myVote ?? null;

  $q("interactPanel").classList.toggle("hidden", !(p || Q.handsOn));
  $q("pollBox").classList.toggle("hidden", !p);
  $q("raiseBtn").classList.toggle("hidden", !Q.handsOn);
  $q("raiseBtn").textContent = Q.myHand ? "Lower hand" : "Raise hand";
  if (!p) return;

  $q("pollQ").textContent = p.question;
  const opts = $q("pollOpts");
  opts.innerHTML = "";
  p.options.forEach((label, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `btn ${Q.myVote === i ? "primary" : "ghost"}`;
    btn.textContent = label;
    btn.disabled = !p.open || Q.myVote !== null;
    btn.addEventListener("click", () => sendStudent({ type: "poll:vote", index: i }));
    opts.appendChild(btn);
  });

  let info = "";
  if (!p.open) info = "The poll is closed.";
  else if (Q.myVote !== null) info = "Thanks, your answer was sent.";
  if (p.counts) {
    const results = p.options.map((o, i) => `${o}: ${p.counts[i] || 0}`).join(", ");
    info += `${info ? " " : ""}Results: ${results} (${p.total || 0} total)`;
  }
  $q("pollInfo").textContent = info;
}

$q("raiseBtn").addEventListener("click", () => sendStudent({ type: "hand:toggle" }));

setInterval(() => {
  if (Q.ws && Q.ws.readyState === WebSocket.OPEN) Q.ws.send("ping");
}, 25000);

setInterval(() => {
  if (currentStudentCode() !== Q.code) connectStudentInteract();
}, 1000);