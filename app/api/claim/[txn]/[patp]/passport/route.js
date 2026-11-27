export const runtime = "nodejs";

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
  const response = await fetch(
    `${apiBase}/api/claim/${encodeURIComponent(txn)}/${encodeURIComponent(patp)}/passport`,
    {
      method: "GET",
      cache: "no-store",
      headers: {
        Authorization: authHeader,
      },
    }
  );

  const body = await response.arrayBuffer();
  const headers = new Headers();
  headers.set("cache-control", "no-store");
  const contentType = response.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const contentDisposition = response.headers.get("content-disposition");
  if (contentDisposition) headers.set("content-disposition", contentDisposition);
  return new Response(body, { status: response.status, headers });
}
