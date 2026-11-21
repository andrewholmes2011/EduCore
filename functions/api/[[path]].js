export async function onRequest(context) {
  const url = new URL(context.request.url);
  const suffix = url.pathname.replace(/^\/api\/?/, "");
  const target = new URL("https://educore-api.andrewsarmy-cf.workers.dev/" + suffix);
  target.search = url.search;
  const headers = new Headers(context.request.headers);
  headers.set("Origin", "https://educore-sis.pages.dev");
  headers.delete("host");
  const upstream = await fetch(target.toString(), {
    method: context.request.method,
    headers,
    body: ["GET", "HEAD"].includes(context.request.method) ? undefined : context.request.body,
    redirect: "manual"
  });
  const out = new Headers(upstream.headers);
  out.delete("access-control-allow-origin");
  out.delete("access-control-allow-credentials");
  out.set("cache-control", "no-store");
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}