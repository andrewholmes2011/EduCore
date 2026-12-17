// src/sfu.ts
// Thin wrapper around the Cloudflare Realtime SFU REST API.

type Env = any;

export class SfuConfigError extends Error {}

function requireConfig(env: Env): { appId: string; secret: string } {
  const appId = String(env.SFU_APP_ID || "").trim();
  const secret = String(env.SFU_APP_SECRET || "").trim();

  if (!appId) {
    throw new SfuConfigError("SFU_APP_ID is not set. Add it to [vars] in wrangler.json and redeploy.");
  }
  if (!secret) {
    throw new SfuConfigError("SFU_APP_SECRET is not set. Run: npx wrangler secret put SFU_APP_SECRET");
  }
  if (!/^[0-9a-f]{32}$/i.test(appId)) {
    throw new SfuConfigError(
      "SFU_APP_ID does not look like an SFU app ID (expected 32 hex characters). Got: " + appId
    );
  }
  if (/\s/.test(secret)) {
    throw new SfuConfigError(
      "SFU_APP_SECRET contains whitespace - it was almost certainly pasted with a trailing newline. " +
      "Re-run: npx wrangler secret put SFU_APP_SECRET"
    );
  }

  return { appId, secret };
}

export async function sfu(env: Env, path: string, init: RequestInit = {}): Promise<any> {
  const { appId, secret } = requireConfig(env);

  const res = await fetch("https://rtc.live.cloudflare.com/v1/apps/" + appId + path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + secret,
      ...(init.headers || {}),
    },
  });

  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }

  if (res.status === 401) {
    throw new Error(
      "Realtime SFU rejected the credentials (401). SFU_APP_ID and SFU_APP_SECRET do not belong to the " +
      "same app, or the secret was rotated. Copy both values from the same app at " +
      "dash.cloudflare.com > Realtime > Serverless SFU, then run: npx wrangler secret put SFU_APP_SECRET"
    );
  }

  if (!res.ok) {
    throw new Error(
      "Realtime SFU " + (init.method || "GET") + " " + path + " failed (" + res.status + "): " +
      (data.errorDescription || data.errorCode || res.statusText)
    );
  }

  return data;
}
