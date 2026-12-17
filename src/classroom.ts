// One Durable Object per classroom code. It owns:
//  - the active broadcast (publisher session, video track, optional audio track)
//  - the teacher's "forced full screen" flag
//  - WebSocket fan-out so students never need to poll
//  - an end-of-broadcast safety net if the teacher's publishing tab disappears

import type { Env } from "./types";

type Role = "teacher" | "viewer";

interface Live {
  broadcastId: number;
  sessionId: string;
  trackName: string;
  audioTrackName: string | null;
}

const PUBLISHER_GRACE_MS = 15_000;

export class ClassroomRoom {
  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(req: Request): Promise<Response> {
    const { pathname } = new URL(req.url);

    if (req.method === "GET" && pathname === "/ws") return this.connect(req);
    if (req.method === "GET" && pathname === "/state") return Response.json(await this.snapshot());

    if (req.method === "POST" && pathname === "/start") {
      const body = (await req.json()) as Live;
      await this.endBroadcast();
      await this.ctx.storage.put("live", { ...body, audioTrackName: body.audioTrackName ?? null });
      await this.notify();
      return Response.json({ ok: true });
    }

    if (req.method === "POST" && pathname === "/stop") {
      await this.endBroadcast();
      return Response.json({ ok: true });
    }

    if (req.method === "POST" && pathname === "/force") {
      const body = (await req.json()) as { enabled: boolean };
      await this.ctx.storage.put("force", !!body.enabled);
      await this.notify();
      return Response.json({ ok: true });
    }

    return new Response("Not found", { status: 404 });
  }

  private async connect(req: Request): Promise<Response> {
    const role: Role = req.headers.get("X-Role") === "teacher" ? "teacher" : "viewer";
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server, [role]);
    server.send(JSON.stringify(await this.snapshot()));
    await this.notify(server);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") {
      ws.send("pong");
      return;
    }
    if (typeof message === "string" && this.ctx.getTags(ws).includes("teacher")) {
      try {
        const msg = JSON.parse(message) as { type?: string; sessionId?: unknown };
        if (msg.type === "publishing" && typeof msg.sessionId === "string") {
          ws.serializeAttachment({ publishing: msg.sessionId });
        }
      } catch {
        // ignore malformed messages
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleGone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleGone(ws);
  }

  async alarm(): Promise<void> {
    if (!(await this.publisherConnected())) await this.endBroadcast();
  }

  private async handleGone(ws: WebSocket): Promise<void> {
    if (this.ctx.getTags(ws).includes("teacher")) {
      const live = await this.ctx.storage.get<Live>("live");
      if (live && !(await this.publisherConnected(ws))) {
        await this.ctx.storage.setAlarm(Date.now() + PUBLISHER_GRACE_MS);
      }
    } else {
      await this.notify();
    }
  }

  private async publisherConnected(exclude?: WebSocket): Promise<boolean> {
    const live = await this.ctx.storage.get<Live>("live");
    if (!live) return false;
    return this.ctx.getWebSockets("teacher").some((ws) => {
      if (ws === exclude) return false;
      const attachment = ws.deserializeAttachment() as { publishing?: string } | null;
      return attachment?.publishing === live.sessionId;
    });
  }

  private async snapshot(exclude?: WebSocket) {
    const live = await this.ctx.storage.get<Live>("live");
    const forceFullscreen = (await this.ctx.storage.get<boolean>("force")) ?? false;
    return {
      type: "state",
      active: !!live,
      sessionId: live?.sessionId ?? null,
      trackName: live?.trackName ?? null,
      audioTrackName: live?.audioTrackName ?? null,
      forceFullscreen,
      viewers: this.ctx.getWebSockets("viewer").filter((ws) => ws !== exclude).length,
    };
  }

  private async notify(exclude?: WebSocket): Promise<void> {
    const payload = JSON.stringify(await this.snapshot(exclude));
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(payload);
      } catch {
        // socket already closing; cleanup happens in webSocketClose
      }
    }
  }

  private async endBroadcast(): Promise<void> {
    const live = await this.ctx.storage.get<Live>("live");
    if (!live) return;
    await this.env.DB.prepare(
      "UPDATE broadcasts SET status = 'ended', ended_at = datetime('now') WHERE id = ?",
    )
      .bind(live.broadcastId)
      .run();
    await this.ctx.storage.delete("live");
    await this.ctx.storage.deleteAlarm();
    await this.notify();
  }
}
