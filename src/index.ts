import { ClassroomRoom } from "./classroom";
import { signToken, verifyToken, verifyPassword } from "./auth";
import { newSession, addTracks, renegotiate, SfuError } from "./sfu";
import type { Env, Teacher } from "./types";

export { ClassroomRoom };

const SESSION_TTL_SECONDS = 8 * 60 * 60;
const CODE_RE = /^[A-Z2-9]{6}$/;
const SESSION_ID_RE = /^[\w-]{8,128}$/;
const TRACK_RE = /^screen-[\w-]{4,40}$/;
const DEVICE_RE = /^[\w-]{1,64}$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// ---------- helpers ----------

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

function fail(message: string, status = 400): Response {
  return json({ error: message }, status);
}

async function readJson<T>(req: Request): Promise<Partial<T> | null> {
  try {
    return (await req.json()) as Partial<T>;
  } catch {
    return null;
  }
}

function randomCode(): string {
  // 32 characters divides 256 evenly, so modulo gives an unbiased pick.
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

function excludedIps(env: Env): string[] {
  return (env.EXCLUDED_IPS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function roomStub(env: Env, code: string) {
  return env.CLASSROOM.get(env.CLASSROOM.idFromName(code));
}

/** Turns a Realtime SFU failure into a 502 that names the real cause. */
function sfuFailure(err: unknown): Response {
  if (err instanceof SfuError) {
    console.error("SFU call failed", err.status, err.method, err.path, err.message);
    return json({ error: err.message, sfuStatus: err.status }, 502);
  }
  throw err;
}

/** Returns the signed-in teacher, or throws a 401 Response (caught in fetch()). */
async function teacher(req: Request, env: Env): Promise<Teacher> {
  const match = (req.headers.get("Cookie") ?? "").match(/(?:^|;\s*)cb_session=([^;]+)/);
  if (match) {
    const session = await verifyToken<{ tid: number; exp: number }>(
      match[1],
      env.SESSION_SECRET,
    );
    if (session) {
      const row = await env.DB.prepare("SELECT id, username FROM teachers WHERE id = ?")
        .bind(session.tid)
        .first<Teacher>();
      if (row) return row;
    }
  }
  throw fail("Teacher sign-in required", 401);
}

async function ownedClassroom(env: Env, teacherId: number, code: string) {
  return env.DB.prepare("SELECT id, code, name FROM classrooms WHERE code = ? AND teacher_id = ?")
    .bind(code, teacherId)
    .first<{ id: number; code: string; name: string }>();
}

// ---------- auth ----------

async function login(req: Request, env: Env): Promise<Response> {
  const body = await readJson<{ username: string; password: string }>(req);
  const username = body?.username?.trim();
  const password = body?.password ?? "";

  if (!username || !password) return fail("Username and password are required");

  const row = await env.DB.prepare(
    "SELECT id, username, password_hash FROM teachers WHERE username = ?",
  )
    .bind(username)
    .first<{ id: number; username: string; password_hash: string }>();

  if (!row || !(await verifyPassword(password, row.password_hash))) {
    return fail("Invalid username or password", 401);
  }

  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const token = await signToken({ tid: row.id, exp }, env.SESSION_SECRET);

  return json({ teacher: { id: row.id, username: row.username } }, 200, {
    "Set-Cookie": `cb_session=${token}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=Strict`,
  });
}

// ---------- routes ----------

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  const p = url.pathname;
  const m = req.method;

  // Auth
  if (p === "/api/auth/login" && m === "POST") return login(req, env);

  if (p === "/api/auth/logout" && m === "POST") {
    return json({ ok: true }, 200, {
      "Set-Cookie": "cb_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict",
    });
  }

  if (p === "/api/auth/me" && m === "GET") {
    return json({ teacher: await teacher(req, env) });
  }

  // Classrooms (public)
  if (p === "/api/classroom/active" && m === "GET") {
    const row = await env.DB.prepare(
      "SELECT code, name FROM classrooms WHERE active = 1 ORDER BY created_at DESC, id DESC LIMIT 1",
    ).first();
    return json(row ?? { code: null });
  }

  // Classrooms (teacher)
  if (p === "/api/classroom/create" && m === "POST") {
    const t = await teacher(req, env);
    const body = await readJson<{ name: string }>(req);
    const name = body?.name?.trim();
    if (!name || name.length > 80) return fail("Classroom name is required (max 80 characters)");

    const code = randomCode();
    await env.DB.prepare("INSERT INTO classrooms (code, name, teacher_id) VALUES (?, ?, ?)")
      .bind(code, name, t.id)
      .run();
    return json({ code, name }, 201);
  }

  if (p === "/api/classroom/mine" && m === "GET") {
    const t = await teacher(req, env);
    const { results } = await env.DB.prepare(
      "SELECT code, name, active FROM classrooms WHERE teacher_id = ? ORDER BY created_at DESC",
    )
      .bind(t.id)
      .all();
    return json({ classrooms: results });
  }

  // Delete a classroom (teacher)
  const del = p.match(/^\/api\/classroom\/([A-Z2-9]{6})$/);
  if (del && m === "DELETE") {
    const t = await teacher(req, env);
    const c = await ownedClassroom(env, t.id, del[1]);
    if (!c) return fail("Classroom not found", 404);

    await roomStub(env, c.code).fetch("https://room/stop", { method: "POST" });
    await env.DB.prepare("DELETE FROM devices WHERE classroom_id = ?").bind(c.id).run();
    await env.DB.prepare("DELETE FROM broadcasts WHERE classroom_id = ?").bind(c.id).run();
    await env.DB.prepare("DELETE FROM classrooms WHERE id = ?").bind(c.id).run();
    return json({ ok: true });
  }

  // Classroom by code (public) and student join/websocket
  const cm = p.match(/^\/api\/classroom\/([A-Z2-9]{6})(\/ws|\/join)?$/);
  if (cm) {
    const code = cm[1];
    const sub = cm[2];

    const room = await env.DB.prepare("SELECT code, name, active FROM classrooms WHERE code = ?")
      .bind(code)
      .first<{ code: string; name: string; active: number }>();
    if (!room) return fail("Classroom not found", 404);

    if (!sub && m === "GET") {
      const ip = req.headers.get("CF-Connecting-IP") ?? "";
      return json({ ...room, excluded: excludedIps(env).includes(ip) });
    }

    if (sub === "/join" && m === "POST") return json({ ok: true, ...room });

    if (sub === "/ws" && m === "GET") {
      const h = new Headers(req.headers);
      const role = url.searchParams.get("role") === "agent" ? "agent" : "viewer";
      h.set("X-Role", role);

      if (role === "agent") {
        const device = url.searchParams.get("device") ?? "";
        if (!DEVICE_RE.test(device)) return fail("Invalid device id", 400);
        h.set("X-Device", device);
      }

      return roomStub(env, code).fetch("https://room/ws", { headers: h });
    }
  }

  // Teacher websocket for live status and publishing heartbeat
  const tw = p.match(/^\/api\/teacher\/ws\/([A-Z2-9]{6})$/);
  if (tw && m === "GET") {
    const t = await teacher(req, env);
    const c = await ownedClassroom(env, t.id, tw[1]);
    if (!c) return fail("Classroom not found", 404);

    const h = new Headers(req.headers);
    h.set("X-Role", "teacher");
    return roomStub(env, c.code).fetch("https://room/ws", { headers: h });
  }

  // Broadcast (teacher)
  if (p === "/api/sfu/publish" && m === "POST") {
    const t = await teacher(req, env);
    const b = await readJson<{ code: string; sdp: string; mid: string; audioMid?: string }>(req);
    if (!b || !CODE_RE.test(b.code ?? "") || !b.sdp || !b.mid) {
      return fail("Invalid publish request");
    }
    if (!(await ownedClassroom(env, t.id, b.code!))) return fail("Classroom not found", 404);

    const trackName = `screen-${crypto.randomUUID().slice(0, 8)}`;
    const tracks: any[] = [{ location: "local", trackName, mid: b.mid }];
    if (b.audioMid) {
      tracks.push({ location: "local", trackName: `${trackName}-audio`, mid: b.audioMid });
    }

    try {
      const sessionId = await newSession(env);
      const res = await addTracks(env, sessionId, {
        sessionDescription: { type: "offer", sdp: b.sdp },
        tracks,
      });
      return json({ sessionId, trackName, sessionDescription: res.sessionDescription });
    } catch (err) {
      return sfuFailure(err);
    }
  }

  if (p === "/api/broadcast/start" && m === "POST") {
    const t = await teacher(req, env);
    const b = await readJson<{ code: string; sessionId: string; trackName: string }>(req);
    if (
      !b ||
      !CODE_RE.test(b.code ?? "") ||
      !SESSION_ID_RE.test(b.sessionId ?? "") ||
      !TRACK_RE.test(b.trackName ?? "")
    ) {
      return fail("Invalid broadcast request");
    }

    const c = await ownedClassroom(env, t.id, b.code!);
    if (!c) return fail("Classroom not found", 404);

    const inserted = await env.DB.prepare(
      "INSERT INTO broadcasts (classroom_id, teacher_id, status) VALUES (?, ?, 'live')",
    )
      .bind(c.id, t.id)
      .run();

    const res = await roomStub(env, c.code).fetch("https://room/start", {
      method: "POST",
      body: JSON.stringify({
        broadcastId: inserted.meta.last_row_id,
        sessionId: b.sessionId,
        trackName: b.trackName,
      }),
    });
    return json(await res.json());
  }

  if (p === "/api/broadcast/stop" && m === "POST") {
    const t = await teacher(req, env);
    const b = await readJson<{ code: string }>(req);
    const c = b && CODE_RE.test(b.code ?? "") ? await ownedClassroom(env, t.id, b.code!) : null;
    if (!c) return fail("Classroom not found", 404);

    await roomStub(env, c.code).fetch("https://room/stop", { method: "POST" });
    return json({ ok: true });
  }

  if (p === "/api/broadcast/status" && m === "GET") {
    const t = await teacher(req, env);
    const code = url.searchParams.get("code") ?? "";
    const c = CODE_RE.test(code) ? await ownedClassroom(env, t.id, code) : null;
    if (!c) return fail("Classroom not found", 404);
    return roomStub(env, c.code).fetch("https://room/state");
  }

  // SFU signaling (student subscribe/answer is public but only for the live publisher session)
  if (p === "/api/sfu/subscribe" && m === "POST") {
    const b = await readJson<{ code: string; publisherSessionId: string; trackName: string }>(req);
    if (
      !b ||
      !CODE_RE.test(b.code ?? "") ||
      !SESSION_ID_RE.test(b.publisherSessionId ?? "") ||
      !TRACK_RE.test(b.trackName ?? "")
    ) {
      return fail("Invalid subscribe request");
    }

    const state = await roomStub(env, b.code!)
      .fetch("https://room/state")
      .then((r) =>
        r.json<{ active: boolean; sessionId: string | null; trackName: string | null }>(),
      );

    if (!state.active || state.sessionId !== b.publisherSessionId || state.trackName !== b.trackName) {
      return fail("No matching active broadcast", 409);
    }

    try {
      const sessionId = await newSession(env);
      const res = await addTracks(env, sessionId, {
        tracks: [{ location: "remote", sessionId: b.publisherSessionId, trackName: b.trackName }],
      });
      return json({
        sessionId,
        sessionDescription: res.sessionDescription,
        requiresImmediateRenegotiation: res.requiresImmediateRenegotiation ?? false,
      });
    } catch (err) {
      return sfuFailure(err);
    }
  }

  if (p === "/api/sfu/answer" && m === "POST") {
    const b = await readJson<{ code: string; sessionId: string; sdp: string }>(req);
    if (!b || !CODE_RE.test(b.code ?? "") || !SESSION_ID_RE.test(b.sessionId ?? "") || !b.sdp) {
      return fail("Invalid answer request");
    }

    try {
      await renegotiate(env, b.sessionId!, { type: "answer", sdp: b.sdp });
      return json({ ok: true });
    } catch (err) {
      return sfuFailure(err);
    }
  }

  // Devices (teacher)
  if (p === "/api/devices" && m === "GET") {
    const t = await teacher(req, env);
    const { results } = await env.DB.prepare(
      `SELECT d.id, d.display_name, d.ip_address, d.is_excluded, d.last_seen, c.code AS classroom_code
         FROM devices d JOIN classrooms c ON c.id = d.classroom_id
        WHERE c.teacher_id = ? ORDER BY d.display_name`,
    )
      .bind(t.id)
      .all();
    return json({ devices: results });
  }

  if (p === "/api/devices/register" && m === "POST") {
    const t = await teacher(req, env);
    const b = await readJson<{ classroomCode: string; displayName: string; ipAddress?: string }>(req);
    const c =
      b && CODE_RE.test(b.classroomCode ?? "")
        ? await ownedClassroom(env, t.id, b.classroomCode!)
        : null;
    if (!c) return fail("Classroom not found", 404);

    const displayName = b?.displayName?.trim();
    if (!displayName || displayName.length > 80) {
      return fail("Display name is required (max 80 characters)");
    }

    const ip = b?.ipAddress?.trim() || req.headers.get("CF-Connecting-IP") || null;

    const existing = await env.DB.prepare(
      "SELECT id FROM devices WHERE classroom_id = ? AND display_name = ?",
    )
      .bind(c.id, displayName)
      .first<{ id: number }>();

    if (existing) {
      await env.DB.prepare(
        "UPDATE devices SET ip_address = ?, last_seen = datetime('now') WHERE id = ?",
      )
        .bind(ip, existing.id)
        .run();
      return json({ id: existing.id, displayName });
    }

    const inserted = await env.DB.prepare(
      "INSERT INTO devices (classroom_id, display_name, ip_address) VALUES (?, ?, ?)",
    )
      .bind(c.id, displayName, ip)
      .run();

    return json({ id: inserted.meta.last_row_id, displayName }, 201);
  }

  const dm = p.match(/^\/api\/devices\/(\d+)\/exclude$/);
  if (dm && m === "POST") {
    const t = await teacher(req, env);
    const b = await readJson<{ excluded: boolean }>(req);

    const row = await env.DB.prepare(
      `SELECT d.id FROM devices d JOIN classrooms c ON c.id = d.classroom_id
        WHERE d.id = ? AND c.teacher_id = ?`,
    )
      .bind(Number(dm[1]), t.id)
      .first<{ id: number }>();
    if (!row) return fail("Device not found", 404);

    await env.DB.prepare("UPDATE devices SET is_excluded = ? WHERE id = ?")
      .bind(b?.excluded ? 1 : 0, row.id)
      .run();
    return json({ ok: true });
  }

  return fail("Not found", 404);
}

// ---------- entry ----------

export default {
  async fetch(req: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    try {
      if (url.pathname.startsWith("/api/")) {
        return await handleApi(req, env, url);
      }
      return await env.ASSETS.fetch(req);
    } catch (err) {
      if (err instanceof Response) return err;
      console.error("Unhandled error", err);
      return fail(err instanceof Error ? err.message : "Server error", 500);
    }
  },
} satisfies ExportedHandler<Env>;
