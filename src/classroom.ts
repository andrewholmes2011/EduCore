// src/classroom.ts — one Durable Object per classroom code.

/** How long a broadcast survives after the last teacher socket disappears. */
const PUBLISHER_GRACE_MS = 15_000;

type Env = any; // swap for your real Env type if it is defined elsewhere

export class ClassroomRoom {
  ctx: DurableObjectState;
  env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(req: Request): Promise<Response> {
    const { pathname } = new URL(req.url);

    if (req.method === "GET" && pathname === "/ws") return this.connect(req);
    if (req.method === "GET" && pathname === "/state") return Response.json(await this.snapshot());

    if (req.method === "POST" && pathname === "/start") {
      const body: any = await req.json();
      if (!body?.sessionId || !body?.trackName) {
        return Response.json({ error: "sessionId and trackName are required" }, { status: 400 });
      }

      // Tear down any previous broadcast silently so viewers don't flicker
      // to "inactive" between the two notify() calls.
      await this.endBroadcast(true);
      await this.ctx.storage.put("live", body);
      await this.ctx.storage.deleteAlarm();
      this.markPublishing(body.sessionId);
      await this.notify();
      return Response.json({ ok: true });
    }

    if (req.method === "POST" && pathname === "/stop") {
      await this.endBroadcast();
      return Response.json({ ok: true });
    }

    return new Response("Not found", { status: 404 });
  }

  // ---------------------------------------------------------------- sockets

  async connect(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const role = req.headers.get("X-Role") || url.searchParams.get("role") || "viewer";
    const device = req.headers.get("X-Device") || url.searchParams.get("device") || "";

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const tags: string[] = [role];
    if (role === "agent" && device) tags.push("device:" + device);

    this.ctx.acceptWebSocket(server, tags);

    // A teacher socket that connects while a broadcast is live is the publisher,
    // even if the client never re-announces it after a reconnect.
    if (role === "teacher") {
      const live: any = await this.ctx.storage.get("live");
      if (live?.sessionId) {
        try {
          server.serializeAttachment({ publishing: live.sessionId });
        } catch {
          // best effort
        }
        await this.ctx.storage.deleteAlarm();
      }
    }

    try {
      server.send(JSON.stringify(await this.snapshot(server)));
    } catch {
      // best effort
    }

    if (role !== "agent") await this.notify(server);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") {
      ws.send("pong");
      return;
    }

    if (typeof message !== "string") return;

    let msg: any = null;
    try {
      msg = JSON.parse(message);
    } catch {
      msg = null;
    }

    if (!msg) return;

    // JSON keepalive — the client sends {"type":"ping"} and expects a reply.
    if (msg.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }

    // ---- TeachControl relay ----
    if (typeof msg.type === "string" && msg.type.startsWith("teach:")) {
      this.handleTeach(ws, msg);
      return;
    }

    // ---- publisher heartbeat ----
    if (msg.type === "publishing" && typeof msg.sessionId === "string") {
      if (!this.ctx.getTags(ws).includes("teacher")) return;
      ws.serializeAttachment({ publishing: msg.sessionId });
      // The publisher is back; cancel any pending teardown.
      await this.ctx.storage.deleteAlarm();
    }
  }

  async webSocketClose(
    ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    await this.handleGone(ws);
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    await this.handleGone(ws);
  }

  // ---------------------------------------------------------------- teach relay

  private handleTeach(ws: WebSocket, msg: any): void {
    if (msg.type === "teach:hello") return;

    const tags = this.ctx.getTags(ws);

    // Teacher console -> host extension
    if (tags.includes("teacher")) {
      const deviceId = msg.deviceId ? String(msg.deviceId) : "";
      const targets = deviceId ? this.ctx.getWebSockets("device:" + deviceId) : [];
      const target = targets.find((s) => s.readyState === WebSocket.OPEN);

      if (target) {
        try {
          target.send(JSON.stringify(msg));
        } catch {
          // dropped
        }
      } else {
        try {
          ws.send(
            JSON.stringify({
              type: "teach:error",
              deviceId: msg.deviceId,
              message: "host not connected",
            }),
          );
        } catch {
          // dropped
        }
      }
      return;
    }

    // Host extension -> every teacher console in the room
    const payload = JSON.stringify(msg);
    for (const t of this.ctx.getWebSockets("teacher")) {
      if (t === ws) continue;
      if (t.readyState !== WebSocket.OPEN) continue;
      try {
        t.send(payload);
      } catch {
        // dropped
      }
    }
  }

  // ---------------------------------------------------------------- broadcast

  async alarm(): Promise<void> {
    const live: any = await this.ctx.storage.get("live");
    if (!live) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    // Someone reconnected during the grace window — keep the broadcast up.
    if (await this.publisherConnected()) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.endBroadcast();
  }

  async handleGone(ws: WebSocket): Promise<void> {
    if (this.ctx.getTags(ws).includes("teacher")) {
      const live: any = await this.ctx.storage.get("live");
      if (live && !(await this.publisherConnected(ws))) {
        await this.ctx.storage.setAlarm(Date.now() + PUBLISHER_GRACE_MS);
      }
      return;
    }
    await this.notify();
  }

  /**
   * True when a teacher socket other than `exclude` is still connected.
   *
   * Requiring an attachment that matches live.sessionId meant every reconnect
   * produced a fresh socket with no attachment, so the grace alarm fired and
   * killed the broadcast mid-lesson. An open teacher socket while a broadcast
   * is live is the publisher.
   */
  async publisherConnected(exclude?: WebSocket): Promise<boolean> {
    const live: any = await this.ctx.storage.get("live");
    if (!live) return false;

    return this.ctx.getWebSockets("teacher").some((ws) => {
      if (ws === exclude) return false;
      if (ws.readyState !== WebSocket.OPEN) return false;
      const attachment: any = ws.deserializeAttachment();
      return !attachment?.publishing || attachment.publishing === live.sessionId;
    });
  }

  /** Stamp every connected teacher socket as the publisher for this session. */
  private markPublishing(sessionId: string): void {
    for (const ws of this.ctx.getWebSockets("teacher")) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.serializeAttachment({ publishing: sessionId });
      } catch {
        // socket went away mid-iteration
      }
    }
  }

  async snapshot(exclude?: WebSocket): Promise<any> {
    const live: any = await this.ctx.storage.get("live");
    return {
      type: "state",
      active: !!live,
      sessionId: live?.sessionId ?? null,
      trackName: live?.trackName ?? null,
      viewers: this.ctx.getWebSockets("viewer").filter((ws) => ws !== exclude).length,
    };
  }

  async notify(exclude?: WebSocket): Promise<void> {
    const payload = JSON.stringify(await this.snapshot(exclude));
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      if (ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(payload);
      } catch {
        // dropped
      }
    }
  }

  async endBroadcast(silent = false): Promise<void> {
    const live: any = await this.ctx.storage.get("live");
    if (!live) return;

    if (live.broadcastId != null) {
      try {
        await this.env.DB.prepare(
          "UPDATE broadcasts SET status = 'ended', ended_at = datetime('now') WHERE id = ?",
        )
          .bind(live.broadcastId)
          .run();
      } catch (err) {
        // Never let a DB hiccup leave the room stuck in "live".
        console.error("endBroadcast: failed to close broadcast row", err);
      }
    }

    await this.ctx.storage.delete("live");
    await this.ctx.storage.deleteAlarm();
    if (!silent) await this.notify();
  }
}
