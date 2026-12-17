// src/sfu.ts — thin client for the Cloudflare Realtime SFU API.

const SFU_BASE = "https://rtc.live.cloudflare.com/v1/apps";

interface SfuEnv {
  SFU_APP_ID: string;
  SFU_APP_SECRET: string;
}

export class SfuError extends Error {
  status: number;
  method: string;
  path: string;

  constructor(method: string, path: string, status: number, detail: string) {
    super(`Realtime SFU ${method} ${path} failed (${status}): ${detail}`);
    this.name = "SfuError";
    this.method = method;
    this.path = path;
    this.status = status;
  }
}

async function sfu<T = any>(
  env: SfuEnv,
  path: string,
  method: string,
  body?: unknown,
): Promise<T> {
  if (!env.SFU_APP_ID || !env.SFU_APP_SECRET) {
    throw new SfuError(
      method,
      path,
      0,
      "SFU_APP_ID and/or SFU_APP_SECRET are not set on this Worker",
    );
  }

  const res = await fetch(`${SFU_BASE}/${env.SFU_APP_ID}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.SFU_APP_SECRET}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (!res.ok) {
    const detail =
      data?.errorDescription ??
      data?.errorCode ??
      data?.message ??
      (text ? text.slice(0, 200) : "unknown");
    throw new SfuError(method, path, res.status, String(detail));
  }

  return data as T;
}

export async function newSession(env: SfuEnv): Promise<string> {
  const data = await sfu<{ sessionId: string }>(env, "/sessions/new", "POST");
  return data.sessionId;
}

export function addTracks(env: SfuEnv, sessionId: string, body: unknown) {
  return sfu(env, `/sessions/${sessionId}/tracks/new`, "POST", body);
}

export function renegotiate(env: SfuEnv, sessionId: string, sessionDescription: unknown) {
  return sfu(env, `/sessions/${sessionId}/renegotiate`, "PUT", { sessionDescription });
}
