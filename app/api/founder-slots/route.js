const FOUNDER_SLOT_LIMIT = 500;

const FOUNDER_PRODUCTS = [
  {
    id: "founders-combo",
    label: "Founder Combo Kit",
    deliveryWindow: "Estimated delivery: Q1 2027",
  },
  {
    id: "remote-access-custom-subdomain",
    label: "Remote Access + Custom Subdomain",
    deliveryWindow: "Estimated delivery: Q4 2026",
  },
];

function isIpv4Host(hostname) {
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname);
}

function parseDropletUrl(rawUrl) {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function buildReadUrlCandidates(rawUrl) {
  const parsed = parseDropletUrl(rawUrl);
  if (!parsed) return [];

  const primary = parsed.toString();
  const candidates = [primary];

  // For raw IPv4 over HTTPS, keep HTTPS first and try HTTP only as fallback.
  if (parsed.protocol === "https:" && isIpv4Host(parsed.hostname)) {
    const fallback = new URL(primary);
    fallback.protocol = "http:";
    const fallbackUrl = fallback.toString();
    if (fallbackUrl !== primary) {
      candidates.push(fallbackUrl);
    }
  }

  return candidates;
}

function getDropletReadUrl() {
  if (process.env.ORDER_DB_READ_URL) {
    const candidates = buildReadUrlCandidates(process.env.ORDER_DB_READ_URL);
    return candidates.length > 0 ? candidates : null;
  }

  if (!process.env.ORDER_DB_URL) {
    return null;
  }

  const parsed = parseDropletUrl(process.env.ORDER_DB_URL);
  if (!parsed) {
    return null;
  }

  if (parsed.pathname.endsWith("/founder-orders")) {
    parsed.pathname = parsed.pathname.replace(/\/founder-orders$/, "/founder-orders/slots");
  } else {
    parsed.pathname = `${parsed.pathname.replace(/\/$/, "")}/slots`;
  }

  const candidates = buildReadUrlCandidates(parsed.toString());
  return candidates.length > 0 ? candidates : null;
}

async function fetchFounderCountsFromDroplet() {
  const readUrlCandidates = getDropletReadUrl();
  if (!readUrlCandidates) {
    return { configured: false, products: [] };
  }

  const headers = {
    Accept: "application/json",
  };

  const authToken = process.env.ORDER_DB_TOKEN ?? process.env.FOUNDER_ORDER_DB_TOKEN;
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  const failures = [];

  for (const readUrl of readUrlCandidates) {
    try {
      const response = await fetch(readUrl, {
        method: "GET",
        headers,
        cache: "no-store",
      });

      const body = await response.text();
      const url = new URL(readUrl);
      const summary = `${url.origin}${url.pathname} HTTP ${response.status}, ${new TextEncoder().encode(body).length} bytes`;
      if (!response.ok || !body.trim()) {
        failures.push(summary);
        continue;
      }

      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        failures.push(`${summary}, invalid JSON`);
        continue;
      }
      if (!Array.isArray(payload?.products)) {
        failures.push(`${summary}, missing products array`);
        continue;
      }
      const products = payload.products;
      return {
        configured: true,
        products,
        asOf: payload?.asOf ?? new Date().toISOString(),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown fetch error";
      failures.push(message);
    }
  }

  console.warn("Founder slot counts unavailable:", failures.join(" | "));
  return null;
}

export async function GET() {
  const readUrlCandidates = getDropletReadUrl();

  if (!readUrlCandidates) {
    const fallback = FOUNDER_PRODUCTS.map((product) => ({
      id: product.id,
      label: product.label,
      sold: null,
      remaining: FOUNDER_SLOT_LIMIT,
      limit: FOUNDER_SLOT_LIMIT,
      soldOut: false,
      deliveryWindow: product.deliveryWindow,
      note: "Set ORDER_DB_READ_URL (or ORDER_DB_URL) to enable droplet-backed founder slot counts.",
    }));

    return Response.json({
      configured: false,
      products: fallback,
      asOf: new Date().toISOString(),
    });
  }

  const dropletData = await fetchFounderCountsFromDroplet();
  if (!dropletData) {
    // The store uses its static reservation copy when live counts are unavailable.
    return Response.json(
      { configured: true, available: false, products: [] },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const dropletProductsById = new Map(
    dropletData.products
      .filter((item) => item && typeof item.id === "string")
      .map((item) => [item.id, item])
  );

  const products = FOUNDER_PRODUCTS.flatMap((product) => {
    const fromDroplet = dropletProductsById.get(product.id);
    const count = fromDroplet?.sold ?? fromDroplet?.count;
    if (count == null || String(count).trim() === "") return [];
    const sold = Number(count);
    if (!Number.isSafeInteger(sold) || sold < 0) return [];
    const remaining = Math.max(FOUNDER_SLOT_LIMIT - sold, 0);
    return {
      id: product.id,
      label: product.label,
      sold,
      remaining: Number.isFinite(Number(fromDroplet?.remaining))
        ? Math.max(Number(fromDroplet.remaining), 0)
        : remaining,
      limit: Number.isFinite(Number(fromDroplet?.limit))
        ? Number(fromDroplet.limit)
        : FOUNDER_SLOT_LIMIT,
      soldOut: typeof fromDroplet?.soldOut === "boolean" ? fromDroplet.soldOut : remaining === 0,
      deliveryWindow: fromDroplet?.deliveryWindow ?? product.deliveryWindow,
    };
  });

  return Response.json({
    configured: true,
    available: products.length > 0,
    products,
    asOf: dropletData.asOf ?? new Date().toISOString(),
  });
}
