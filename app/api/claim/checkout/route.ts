import { createHash } from "node:crypto";
import { PRODUCT_CATALOG } from "@/lib/products";

const failure = (status: number) =>
  Response.json({ error: "Checkout claim unavailable" }, { status });

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const transactionId = body?.transactionId;
  const proof = body?.proof;
  if (typeof transactionId !== "string" || !/^txn_[a-z0-9]{26}$/.test(transactionId) ||
      typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return failure(400);

  const api = (process.env.PLANETS_API_URL || process.env.NEXT_PUBLIC_PLANETS_API_URL)?.replace(/\/+$/, "");
  const admin = process.env.DISPENSER_ADMIN_TOKEN;
  const key = process.env.PADDLE_API_KEY;
  if (!api || !admin || !key) return failure(503);
  const paddle = process.env.PADDLE_API_BASE_URL ||
    (process.env.NEXT_PUBLIC_PADDLE_ENVIRONMENT === "sandbox"
      ? "https://sandbox-api.paddle.com" : "https://api.paddle.com");

  try {
    const lookup = await fetch(`${paddle}/transactions/${transactionId}`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: "no-store",
    });
    if (!lookup.ok) return failure(502);
    const { data } = await lookup.json();
    const digest = createHash("sha256").update(proof).digest("hex");
    const price = PRODUCT_CATALOG["planet-identity"].paddlePriceId;
    if (data?.id !== transactionId || data.custom_data?.claimDigest !== digest ||
        !price || !data.items?.some((item: { price?: { id?: string } }) => item.price?.id === price))
      return failure(403);
    if (!["paid", "completed"].includes(data.status) || !data.customer_id) return failure(409);
    const age = Date.now() - Date.parse(data.created_at);
    if (!Number.isFinite(age) || age > 60 * 60_000) return failure(403);

    const response = await fetch(`${api}/v1/claims/token`, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", "Admin-Token": admin },
      body: JSON.stringify({ transactionId, customerId: data.customer_id, ttlSeconds: 1800 }),
    });
    if (!response.ok) return failure([404, 409].includes(response.status) ? 409 : 502);
    const { token, expiresAt } = await response.json();
    if (!token || !expiresAt) return failure(502);
    return Response.json({ token, expiresAt }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return failure(502);
  }
}
