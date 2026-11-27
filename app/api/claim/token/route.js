export const runtime = "nodejs";

function getClaimsApiBaseUrl() {
  return process.env.PLANETS_API_URL ?? process.env.NEXT_PUBLIC_PLANETS_API_URL ?? "";
}

function getPaddleApiBaseUrl() {
  return process.env.PADDLE_API_BASE_URL ?? "https://api.paddle.com";
}

function readTransactionId(payload) {
  const value =
    (typeof payload?.transactionId === "string" && payload.transactionId.trim()) ||
    (typeof payload?.transaction_id === "string" && payload.transaction_id.trim()) ||
    "";
  return value;
}

function readCustomerId(transactionPayload) {
  return (
    (typeof transactionPayload?.data?.customer_id === "string" && transactionPayload.data.customer_id.trim()) ||
    (typeof transactionPayload?.data?.customer?.id === "string" && transactionPayload.data.customer.id.trim()) ||
    ""
  );
}

function isPaidOrCompleted(transactionPayload) {
  const status = String(transactionPayload?.data?.status ?? "").toLowerCase();
  return status === "paid" || status === "completed";
}

async function fetchPaddleTransaction(transactionId, paddleApiKey) {
  const response = await fetch(`${getPaddleApiBaseUrl()}/transactions/${encodeURIComponent(transactionId)}`, {
    method: "GET",
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${paddleApiKey}`,
      "content-type": "application/json",
    },
  });

  const bodyText = await response.text();
  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    body = { error: bodyText || "Unexpected Paddle transaction response" };
  }

  if (!response.ok) {
    throw new Error(`paddle_transaction_lookup_failed_${response.status}`);
  }

  return body;
}

export async function POST(request) {
  const apiBase = getClaimsApiBaseUrl();
  const adminToken = process.env.DISPENSER_ADMIN_TOKEN ?? "";
  const paddleApiKey = process.env.PADDLE_API_KEY ?? "";

  if (!apiBase || !adminToken || !paddleApiKey) {
    return Response.json({ error: "Claim token service is not configured" }, { status: 500 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const transactionId = readTransactionId(payload);
  if (!transactionId) {
    return Response.json({ error: "transactionId is required" }, { status: 400 });
  }

  const requestedTtlSeconds =
    typeof payload?.ttlSeconds === "number" && Number.isFinite(payload.ttlSeconds)
      ? Math.floor(payload.ttlSeconds)
      : null;

  let transactionPayload;
  try {
    transactionPayload = await fetchPaddleTransaction(transactionId, paddleApiKey);
  } catch {
    return Response.json({ error: "Unable to verify transaction" }, { status: 502 });
  }

  const customerId = readCustomerId(transactionPayload);
  if (!customerId) {
    return Response.json({ error: "Transaction has no customer_id" }, { status: 400 });
  }
  if (!isPaidOrCompleted(transactionPayload)) {
    return Response.json({ error: "Transaction is not paid/completed" }, { status: 400 });
  }

  const tokenRequestBody = {
    transactionId,
    customerId,
    ...(requestedTtlSeconds && requestedTtlSeconds > 0 ? { ttlSeconds: requestedTtlSeconds } : {}),
  };

  const response = await fetch(`${apiBase}/v1/claims/token`, {
    method: "POST",
    cache: "no-store",
    headers: {
      "content-type": "application/json",
      "Admin-Token": adminToken,
    },
    body: JSON.stringify(tokenRequestBody),
  });

  const bodyText = await response.text();
  if (!response.ok) {
    return new Response(bodyText || "Token request failed", {
      status: response.status,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return Response.json({ error: "Invalid token response from dispenser" }, { status: 502 });
  }

  const token = typeof body?.token === "string" ? body.token : "";
  const expiresAt = typeof body?.expiresAt === "string" ? body.expiresAt : "";
  if (!token || !expiresAt) {
    return Response.json({ error: "Missing token response fields" }, { status: 502 });
  }

  return Response.json({ token, expiresAt }, { status: 200 });
}
