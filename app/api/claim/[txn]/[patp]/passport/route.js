export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getClaimsApiBaseUrl() {
  return process.env.PLANETS_API_URL ?? process.env.NEXT_PUBLIC_PLANETS_API_URL ?? "";
}

export async function GET(request, { params }) {
  const apiBase = getClaimsApiBaseUrl();
  if (!apiBase) {
    return Response.json({ error: "Claim service is not configured" }, { status: 500 });
  }

  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return Response.json({ error: "Missing bearer token" }, { status: 401 });
  }

  const { txn, patp } = await params;
  const upstreamUrl = new URL(
    `${apiBase}/api/claim/${encodeURIComponent(txn)}/${encodeURIComponent(patp)}/passport`
  );
  upstreamUrl.searchParams.set("fresh", `${Date.now()}-${crypto.randomUUID()}`);
  const response = await fetch(upstreamUrl, {
    method: "GET",
    cache: "no-store",
    headers: {
      Authorization: authHeader,
      "Cache-Control": "no-cache, no-store, max-age=0",
      Pragma: "no-cache",
    },
  });

  const body = await response.arrayBuffer();
  const headers = new Headers();
  headers.set(
    "cache-control",
    "private, no-store, no-cache, must-revalidate, max-age=0"
  );
  headers.set("pragma", "no-cache");
  headers.set("expires", "0");
  const contentType = response.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const contentDisposition = response.headers.get("content-disposition");
  if (contentDisposition) headers.set("content-disposition", contentDisposition);
  return new Response(body, { status: response.status, headers });
}
