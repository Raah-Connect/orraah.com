export const runtime = "nodejs";

function getClaimsApiBaseUrl() {
  return (process.env.PLANETS_API_URL ?? process.env.NEXT_PUBLIC_PLANETS_API_URL ?? "").replace(
    /\/+$/,
    ""
  );
}

export async function POST(request) {
  const apiBase = getClaimsApiBaseUrl();
  if (!apiBase) {
    return Response.json({ error: "Claim service is not configured" }, { status: 500 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const transactionId =
    typeof payload?.transactionId === "string" ? payload.transactionId.trim() : "";
  const recoveryToken =
    typeof payload?.recoveryToken === "string" ? payload.recoveryToken.trim() : "";
  if (!transactionId || !recoveryToken) {
    return Response.json(
      { error: "transactionId and recoveryToken are required" },
      { status: 400 }
    );
  }

  let response;
  try {
    response = await fetch(`${apiBase}/api/claim/recovery`, {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transactionId, recoveryToken }),
    });
  } catch {
    return Response.json({ error: "Claim service is unavailable" }, { status: 502 });
  }

  if (!response.ok) {
    return Response.json(
      { error: "Unable to open recovery link" },
      {
        status: response.status,
        headers: { "cache-control": "no-store" },
      }
    );
  }

  let body;
  try {
    body = await response.json();
  } catch {
    return Response.json({ error: "Invalid claim service response" }, { status: 502 });
  }
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  const expiresAt = typeof body?.expiresAt === "string" ? body.expiresAt.trim() : "";
  if (!token || !expiresAt) {
    return Response.json({ error: "Invalid claim session response" }, { status: 502 });
  }

  return Response.json(
    { token, expiresAt },
    {
      headers: {
        "cache-control": "no-store, private, max-age=0",
        pragma: "no-cache",
      },
    }
  );
}
