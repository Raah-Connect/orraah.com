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

  const { txn } = await params;
  let response;
  try {
    response = await fetch(`${apiBase}/api/claim/${encodeURIComponent(txn)}/status`, {
      method: "GET",
      cache: "no-store",
      headers: {
        Authorization: authHeader,
      },
    });
  } catch {
    return Response.json(
      { error: "Claim service is unavailable" },
      { status: 502 }
    );
  }

  const contentType = response.headers.get("content-type") ?? "application/json";
  const bodyText = await response.text();
  return new Response(bodyText, {
    status: response.status,
    headers: {
      "content-type": contentType,
      "cache-control": "private, no-store, no-cache, must-revalidate, max-age=0",
      pragma: "no-cache",
      expires: "0",
    },
  });
}
