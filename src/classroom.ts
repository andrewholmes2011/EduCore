// One Durable Object per classroom code. It owns:
//  - the active broadcast (publisher session, video track, optional audio track)
//  - the teacher's forced full-screen flag
//  - the poll and raised-hands state (one vote or hand per browser ID)
//  - a live device roster for the teacher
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

interface Poll {
  id: string;
  question: string;
  options: string[];
  open: boolean;
  shareResults: boolean;
}

interface ViewerAttachment {
  id: string;
  bid: string;
}

const PUBLISHER_GRACE_MS = 15_000;
const MAX_OPTIONS = 10;
const MAX_OPTION_LENGTH = 12;
const MAX_QUESTION_LENGTH = 200;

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
    if (role === "viewer") {
      const attachment: ViewerAttachment = {
        id: crypto.randomUUID(),
        bid: req.headers.get("X-Browser-Id") ?? "",
      };
      server.serializeAttachment(attachment);
    }

    server.send(JSON.stringify(await this.snapshot()));
    await this.notify(server);
    await this.pushInteract();

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") {
      ws.send("pong");
      return;
    }
    if (typeof message !== "string") return;

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(message) as Record<string, unknown>;
    } catch {
      return;
    }

    if (this.ctx.getTags(ws)[0] === "teacher") {
      if (msg.type === "publishing" && typeof msg.sessionId === "string") {
        ws.serializeAttachment({ publishing: msg.sessionId });
        return;
      }
      await this.handleTeacher(msg);
      return;
    }

    await this.handleViewer(ws, msg);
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

  // ---------- teacher commands ----------

  private async handleTeacher(msg: Record<string, unknown>): Promise<void> {
    switch (msg.type) {
      case "poll:start": {
        const question = typeof msg.question === "string" ? msg.question.trim() : "";
        const rawOptions: unknown[] = Array.isArray(msg.options) ? msg.options : [];
        const options = rawOptions
          .filter((o): o is string => typeof o === "string")
          .map((o) => o.trim())
          .filter(Boolean);
        if (!question || question.length > MAX_QUESTION_LENGTH) return;
        if (options.length < 2 || options.length > MAX_OPTIONS) return;
        if (options.some((o) => o.length > MAX_OPTION_LENGTH)) return;

        const poll: Poll = {
          id: crypto.randomUUID().slice(0, 8),
          question,
          options,
          open: true,
          shareResults: !!msg.shareResults,
        };
        await this.ctx.storage.put("poll", poll);
        await this.ctx.storage.delete("votes");
        break;
      }

      case "poll:share": {
        const poll = await this.ctx.storage.get<Poll>("poll");
        if (!poll) return;
        poll.shareResults = !!msg.shareResults;
        await this.ctx.storage.put("poll", poll);
        break;
      }

      case "poll:end": {
        const poll = await this.ctx.storage.get<Poll>("poll");
        if (!poll) return;
        poll.open = false;
        await this.ctx.storage.put("poll", poll);
        break;
      }

      case "poll:clear": {
        // Removes the poll and all votes. Student screens clear the poll immediately.
        await this.ctx.storage.delete("poll");
        await this.ctx.storage.delete("votes");
        break;
      }

      case "hands:enable": {
        const on = !!msg.on;
        await this.ctx.storage.put("handsOn", on);
        if (!on) await this.ctx.storage.delete("hands");
        break;
      }

      case "hands:lower": {
        await this.ctx.storage.delete("hands");
        break;
      }

      default:
        return;
    }
    await this.pushInteract();
  }

  // ---------- student actions (one vote and one hand per browser ID) ----------

  private async handleViewer(ws: WebSocket, msg: Record<string, unknown>): Promise<void> {
    const attachment = ws.deserializeAttachment() as ViewerAttachment | null;
    if (!attachment?.bid) return; // no browser ID, so this connection can't vote or raise a hand

    switch (msg.type) {
      case "poll:vote": {
        const poll = await this.ctx.storage.get<Poll>("poll");
        if (!poll || !poll.open) return;
        const index = Number(msg.index);
        if (!Number.isInteger(index) || index < 0 || index >= poll.options.length) return;
        const votes = (await this.ctx.storage.get<Record<string, number>>("votes")) ?? {};
        if (attachment.bid in votes) return;
        votes[attachment.bid] = index;
        await this.ctx.storage.put("votes", votes);
        break;
      }

      case "hand:toggle": {
        if (!(await this.ctx.storage.get<boolean>("handsOn"))) return;
        const hands = (await this.ctx.storage.get<Record<string, true>>("hands")) ?? {};
        if (hands[attachment.bid]) delete hands[attachment.bid];
        else hands[attachment.bid] = true;
        await this.ctx.storage.put("hands", hands);
        break;
      }

      default:
        return;
    }
    await this.pushInteract();
  }

  // ---------- fan-out ----------

  /**
   * Sends poll and hands state.
   * Teachers get counts, the device roster, and short device IDs (never full browser IDs).
   * Students get results only when the teacher has shared them.
   */
  private async pushInteract(): Promise<void> {
    const poll = (await this.ctx.storage.get<Poll>("poll")) ?? null;
    const votes = (await this.ctx.storage.get<Record<string, number>>("votes")) ?? {};
    const hands = (await this.ctx.storage.get<Record<string, true>>("hands")) ?? {};
    const handsOn = (await this.ctx.storage.get<boolean>("handsOn")) ?? false;
    const counts = poll ? poll.options.map((_, i) => Object.values(votes).filter((v) => v === i).length) : [];
    const total = Object.keys(votes).length;
    const roster = this.roster(poll, votes, hands);

    for (const ws of this.ctx.getWebSockets()) {
      try {
        if (this.ctx.getTags(ws)[0] === "teacher") {
          ws.send(
            JSON.stringify({
              type: "interact",
              poll: poll ? { ...poll, counts, total } : null,
              handsOn,
              handsRaised: Object.keys(hands).length,
              roster,
            }),
          );
        } else {
          const attachment = ws.deserializeAttachment() as ViewerAttachment | null;
          const showResults = !!poll && poll.shareResults;
          const myVote = attachment?.bid && attachment.bid in votes ? votes[attachment.bid] : null;
          ws.send(
            JSON.stringify({
              type: "interact",
              poll: poll
                ? {
                    id: poll.id,
                    question: poll.question,
                    options: poll.options,
                    open: poll.open,
                    counts: showResults ? counts : null,
                    total: showResults ? total : null,
                  }
                : null,
              myVote,
              handsOn,
              myHand: !!(attachment?.bid && hands[attachment.bid]),
            }),
          );
        }
      } catch {
        // socket closing; cleanup happens in webSocketClose
      }
    }
  }

  /** One entry per connected browser: short ID, vote label, and hand state. */
  private roster(
    poll: Poll | null,
    votes: Record<string, number>,
    hands: Record<string, true>,
  ): Array<{ device: string; voted: string | null; hand: boolean }> {
    const seen = new Map<string, { device: string; voted: string | null; hand: boolean }>();
    for (const ws of this.ctx.getWebSockets("viewer")) {
      const a = ws.deserializeAttachment() as ViewerAttachment | null;
      if (!a?.bid || seen.has(a.bid)) continue;
      const vote = a.bid in votes ? votes[a.bid] : null;
      seen.set(a.bid, {
        device: a.bid.slice(0, 6),
        voted: vote !== null && poll ? poll.options[vote] : null,
        hand: !!hands[a.bid],
      });
    }
    return [...seen.values()].sort((x, y) => x.device.localeCompare(y.device));
  }

  // ---------- broadcast and presence ----------

  private async handleGone(ws: WebSocket): Promise<void> {
    if (this.ctx.getTags(ws).includes("teacher")) {
      const live = await this.ctx.storage.get<Live>("live");
      if (live && !(await this.publisherConnected(ws))) {
        await this.ctx.storage.setAlarm(Date.now() + PUBLISHER_GRACE_MS);
      }
      return;
    }

    // A student left. If this browser has no other open connection, clear its raised hand
    // right away. Its vote stays in the count.
    const a = ws.deserializeAttachment() as ViewerAttachment | null;
    if (a?.bid) {
      const stillOpen = this.ctx.getWebSockets("viewer").some(
        (other) => other !== ws && (other.deserializeAttachment() as ViewerAttachment | null)?.bid === a.bid,
      );
      if (!stillOpen) {
        const hands = (await this.ctx.storage.get<Record<string, true>>("hands")) ?? {};
        if (hands[a.bid]) {
          delete hands[a.bid];
          await this.ctx.storage.put("hands", hands);
        }
      }
    }
    await this.notify(ws);
    await this.pushInteract();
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