export const runtime = "nodejs";

function getClaimsApiBaseUrl() {
  return (process.env.PLANETS_API_URL ?? process.env.NEXT_PUBLIC_PLANETS_API_URL ?? "").replace(
    /\/+$/,
    ""
  );
}

function resolveDownloadUrl(apiBase, path) {
  const base = new URL(apiBase);
  const target = new URL(path, `${apiBase}/`);
  if (
    target.origin !== base.origin ||
    !target.pathname.startsWith("/api/claim/")
  ) {
    return null;
  }
  target.username = "";
  target.password = "";
  return target;
}

export async function POST(request) {
  const apiBase = getClaimsApiBaseUrl();
  if (!apiBase) {
    return Response.json({ error: "Claim service is not configured" }, { status: 500 });
  }

  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return Response.json({ error: "Missing bearer token" }, { status: 401 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const path = typeof payload?.path === "string" ? payload.path.trim() : "";
  const upstreamUrl = resolveDownloadUrl(apiBase, path);
  if (!upstreamUrl) {
    return Response.json({ error: "Invalid download path" }, { status: 400 });
  }

  let response;
  try {
    response = await fetch(upstreamUrl, {
      method: "GET",
      cache: "no-store",
      headers: {
        Authorization: authHeader,
        "cache-control": "no-cache, no-store, max-age=0",
      },
    });
  } catch {
    return Response.json({ error: "Claim service is unavailable" }, { status: 502 });
  }

  const headers = new Headers({
    "cache-control": "private, no-store, no-cache, must-revalidate, max-age=0",
    pragma: "no-cache",
  });
  const contentType = response.headers.get("content-type");
  const contentDisposition = response.headers.get("content-disposition");
  if (contentType) headers.set("content-type", contentType);
  if (contentDisposition) headers.set("content-disposition", contentDisposition);

  return new Response(await response.arrayBuffer(), {
    status: response.status,
    headers,
  });
}
