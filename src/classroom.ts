// src/classroom.ts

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
      const body = await req.json();
      await this.endBroadcast();
      await this.ctx.storage.put("live", body);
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

    try {
      server.send(JSON.stringify(await this.snapshot()));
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

    // ---- TeachControl relay ----
    if (msg && typeof msg.type === "string" && msg.type.startsWith("teach:")) {
      this.handleTeach(ws, msg);
      return;
    }

    // ---- existing publisher heartbeat ----
    if (this.ctx.getTags(ws).includes("teacher")) {
      if (msg && msg.type === "publishing" && typeof msg.sessionId === "string") {
        ws.serializeAttachment({ publishing: msg.sessionId });
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleGone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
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
          ws.send(JSON.stringify({
            type: "teach:error",
            deviceId: msg.deviceId,
            message: "host not connected"
          }));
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
    if (!(await this.publisherConnected())) await this.endBroadcast();
  }

  async handleGone(ws: WebSocket): Promise<void> {
    if (this.ctx.getTags(ws).includes("teacher")) {
      const live = await this.ctx.storage.get("live");
      if (live && !(await this.publisherConnected(ws))) {
        await this.ctx.storage.setAlarm(Date.now() + PUBLISHER_GRACE_MS);
      }
    } else {
      await this.notify();
    }
  }

  async publisherConnected(exclude?: WebSocket): Promise<boolean> {
    const live: any = await this.ctx.storage.get("live");
    if (!live) return false;
    return this.ctx.getWebSockets("teacher").some((ws) => {
      if (ws === exclude) return false;
      const attachment: any = ws.deserializeAttachment();
      return attachment?.publishing === live.sessionId;
    });
  }

  async snapshot(exclude?: WebSocket): Promise<any> {
    const live: any = await this.ctx.storage.get("live");
    return {
      type: "state",
      active: !!live,
      sessionId: live?.sessionId ?? null,
      trackName: live?.trackName ?? null,
      viewers: this.ctx.getWebSockets("viewer").filter((ws) => ws !== exclude).length
    };
  }

  async notify(exclude?: WebSocket): Promise<void> {
    const payload = JSON.stringify(await this.snapshot(exclude));
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(payload);
      } catch {
        // dropped
      }
    }
  }

  async endBroadcast(): Promise<void> {
    const live: any = await this.ctx.storage.get("live");
    if (!live) return;
    await this.env.DB.prepare(
      "UPDATE broadcasts SET status = 'ended', ended_at = datetime('now') WHERE id = ?"
    ).bind(live.broadcastId).run();
    await this.ctx.storage.delete("live");
    await this.ctx.storage.deleteAlarm();
    await this.notify();
  }
}
