// public/common.js — shared helpers for every EduCore page.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export const CODE_RE = /^[A-Z2-9]{6}$/;

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

/** JSON fetch against the Worker API. Throws with the server's error message. */
export async function api(path, { method = "GET", body } = {}) {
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

export function wsUrl(path) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}${path}`;
}

/** Banner helper bound to an element. banner(text) shows, banner(null) hides. */
export function makeBanner(el) {
  return function banner(text, isError = false) {
    if (!el) return;
    if (!text) {
      el.classList.add("hidden");
      el.textContent = "";
      return;
    }
    el.textContent = text;
    el.classList.toggle("error", isError);
    el.classList.remove("hidden");
  };
}

/** Append-only activity log bound to an element. */
export function makeLogger(el) {
  return function log(line) {
    if (!el) return;
    const time = new Date().toLocaleTimeString();
    el.textContent += `[${time}] ${line}\n`;
    el.scrollTop = el.scrollHeight;
  };
}

/**
 * Cloudflare's SFU is non-trickle: the SDP you POST must already contain ICE
 * candidates, otherwise the SFU accepts the request but can never route media.
 */
export function waitForIceGathering(pc, timeoutMs = 3000) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();

  return new Promise((resolve) => {
    const finish = () => {
      pc.removeEventListener("icegatheringstatechange", onChange);
      clearTimeout(timer);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

/**
 * WebSocket with automatic reconnect, exponential backoff and a JSON keepalive.
 * The Durable Object answers {"type":"ping"} with {"type":"pong"}.
 */
export function connectSocket(path, handlers = {}) {
  const { onOpen, onMessage, onClose, onStatus } = handlers;

  let ws = null;
  let retry = 0;
  let closedByUs = false;
  let pingTimer = null;

  function clearPing() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function open() {
    ws = new WebSocket(wsUrl(path));

    ws.onopen = () => {
      retry = 0;
      clearPing();
      pingTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 20000);
      onStatus?.("open");
      onOpen?.(ws);
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg?.type === "pong") return;
      onMessage?.(msg);
    };

    ws.onclose = () => {
      clearPing();
      if (closedByUs) return;
      const delay = Math.min(1000 * 2 ** retry++, 10000);
      onStatus?.("retry", delay);
      onClose?.();
      setTimeout(open, delay);
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };
  }

  open();

  return {
    send(payload) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
        return true;
      }
      return false;
    },
    close() {
      closedByUs = true;
      clearPing();
      try { ws?.close(); } catch {}
    },
    get isOpen() {
      return !!ws && ws.readyState === WebSocket.OPEN;
    },
  };
}
