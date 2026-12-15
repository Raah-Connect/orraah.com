"use client";

import { initializePaddle, type Paddle } from "@paddle/paddle-js";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { PRODUCT_CATALOG, type ProductConfig, type ProductId } from "@/lib/products";

const PADDLE_CLIENT_TOKEN = process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN;
const PADDLE_ENVIRONMENT = process.env.NEXT_PUBLIC_PADDLE_ENVIRONMENT;
const PADDLE_PW_CUSTOMER = process.env.NEXT_PUBLIC_PADDLE_PW_CUSTOMER;
const RESERVATION_PRODUCT_IDS = new Set<ProductId>([
  "founders-combo",
  "remote-access-custom-subdomain",
]);

const UNAVAILABLE_PRODUCT_IDS = new Set<ProductId>();

function getPaddleClientToken(): string {
  const token = PADDLE_CLIENT_TOKEN;
  if (!token) {
    throw new Error("Missing required environment variable: NEXT_PUBLIC_PADDLE_CLIENT_TOKEN");
  }
  return token;
}

function getPaddleEnvironment(): "production" | "sandbox" {
  const value = (PADDLE_ENVIRONMENT ?? "production").trim().toLowerCase();
  return value === "sandbox" ? "sandbox" : "production";
}

function maskToken(token: string): string {
  if (token.length <= 12) return `${token.slice(0, 4)}...`;
  return `${token.slice(0, 8)}...${token.slice(-4)}`;
}

function describePaddleErrorDetail(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object") {
    try {
      return JSON.stringify(detail);
    } catch {
      return "[unserializable error detail]";
    }
  }
  if (detail === null || detail === undefined) return "No detail provided";
  return String(detail);
}

function resolveCheckoutErrorMessage(detail: unknown, debugMeta: string): string {
  const text = describePaddleErrorDetail(detail);
  const normalized = text.toLowerCase();

  if (normalized.includes("transaction_checkout_not_enabled")) {
    return `Paddle checkout is disabled for this account. Finish Paddle onboarding in the vendor dashboard, then retry checkout. Debug: ${debugMeta}`;
  }

  if (
    normalized.includes("transaction_checkout_url_domain_is_not_approved") ||
    normalized.includes("checkout_url_domain_not_approved")
  ) {
    return `This domain is not approved for Paddle checkout. Add/approve this host in Paddle checkout domains and retry. Debug: ${debugMeta}`;
  }

  if (normalized.includes("transaction_price_not_found")) {
    return `Paddle could not find this price in the current account/environment. Confirm the pri_ ID is live and belongs to the same account as your client token. Debug: ${debugMeta}`;
  }

  return `Paddle checkout error: ${text}. Debug: ${debugMeta}`;
}

export default function ProductCheckoutPage() {
  const router = useRouter();
  const params = useParams<{ product: string }>();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const product = useMemo<ProductConfig | null>(() => {
    const productId = params?.product;
    if (!productId) return null;
    const entry = PRODUCT_CATALOG[productId as ProductId];
    return entry ?? null;
  }, [params?.product]);

  const pwCustomer = useMemo(() => {
    const fromQueryId =
      searchParams.get("pwCustomerId")?.trim() ||
      searchParams.get("paddleCustomerId")?.trim() ||
      searchParams.get("customerId")?.trim() ||
      "";

    if (fromQueryId) {
      return { id: fromQueryId };
    }

    const fromQueryEmail =
      searchParams.get("pwCustomerEmail")?.trim() ||
      searchParams.get("customerEmail")?.trim() ||
      searchParams.get("email")?.trim() ||
      "";

    if (fromQueryEmail && fromQueryEmail.includes("@")) {
      return { email: fromQueryEmail };
    }

    const fromEnv = PADDLE_PW_CUSTOMER?.trim() ?? "";
    if (fromEnv) {
      return fromEnv.includes("@") ? { email: fromEnv } : { id: fromEnv };
    }

    return undefined;
  }, [searchParams]);

  const discountCode = useMemo(() => {
    const raw =
      searchParams.get("discount")?.trim() ||
      searchParams.get("discountCode")?.trim() ||
      "";

    if (!raw) return null;
    // Paddle discount/coupon codes are case-insensitive, normalize for consistency.
    return raw.toUpperCase();
  }, [searchParams]);

  async function handleCheckout() {
    if (!product) return;
    if (UNAVAILABLE_PRODUCT_IDS.has(product.id)) {
      setError("This product is not available for purchase yet.");
      return;
    }
    setLoading(true);
    setError(null);

    try {
      if (!product.paddlePriceId) {
        setError("Missing Paddle price ID for this product.");
        return;
      }

      if (!product.paddlePriceId.startsWith("pri_")) {
        setError(
          `Invalid Paddle price ID for ${product.name}. Use a price ID starting with 'pri_' (not product IDs like 'pro_').`
        );
        return;
      }

      const environment = getPaddleEnvironment();
      const token = getPaddleClientToken();
      const host = typeof window !== "undefined" ? window.location.host : "unknown-host";
      const debugMeta = `env=${environment}, token=${maskToken(token)}, host=${host}, priceId=${product.paddlePriceId}`;

      if (environment === "production" && token.startsWith("test_")) {
        setError(
          "Token/environment mismatch: production checkout is using a sandbox token (test_). Update NEXT_PUBLIC_PADDLE_CLIENT_TOKEN to a live token and redeploy/restart."
        );
        return;
      }

      if (environment === "sandbox" && token.startsWith("live_")) {
        setError(
          "Token/environment mismatch: sandbox checkout is using a live token (live_). Set NEXT_PUBLIC_PADDLE_ENVIRONMENT=production or use a sandbox token."
        );
        return;
      }

      const planet = product.id === "planet-identity";
      const proof = planet && window.crypto?.subtle
        ? crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "")
        : "";
      const paddle: Paddle | undefined = await initializePaddle({
        environment,
        token,
        pwCustomer,
        debug: false,
        eventCallback: (event) => {
          if (planet && event.name === "checkout.completed") {
            paddle?.Checkout.close();
            const txn = event.data?.transaction_id;
            if (proof && txn) {
              try {
                sessionStorage.setItem(`planet-proof:${txn}`, proof);
                router.replace(`/claim/${encodeURIComponent(txn)}`);
                return;
              } catch {
                // Private browsing may block storage. Email recovery still works.
              }
            }
            router.replace("/welcome?product=planet-identity");
            return;
          }
          if (event.name === "checkout.error") {
            setError(resolveCheckoutErrorMessage(event.detail, debugMeta));
          }
        },
      });

      if (!paddle) {
        setError("Unable to initialize Paddle checkout.");
        return;
      }

      try {
        await paddle.PricePreview({
          items: [{ priceId: product.paddlePriceId, quantity: 1 }],
        });
      } catch (previewError) {
        const message =
          previewError instanceof Error
            ? previewError.message
            : "Unable to preview this Paddle price.";
        setError(
          `Paddle could not preview this product price. Verify this pri_ ID belongs to the same account as your client token and that the current domain is allowed for this token. Details: ${message}. Debug: ${debugMeta}`
        );
        return;
      }

      const customerId = pwCustomer && "id" in pwCustomer ? pwCustomer.id : "";
      const customerEmail = pwCustomer && "email" in pwCustomer ? pwCustomer.email : "";
      const customData: Record<string, string> = {
        productId: product.id,
        fulfillmentMode: RESERVATION_PRODUCT_IDS.has(product.id) ? "reservation" : "immediate",
        checkoutSource: "store-checkout",
        ...(discountCode ? { discountCode } : {}),
      };

      if (product.id === "planet-identity") {
        if (proof) {
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(proof));
          customData.claimDigest = Array.from(new Uint8Array(digest), byte =>
            byte.toString(16).padStart(2, "0")
          ).join("");
        }
        delete customData.fulfillmentMode;
        if (customerId) {
          customData.customer_id = customerId;
        }
        if (customerEmail) {
          customData.customer_email = customerEmail;
        }
      }

      paddle.Checkout.open({
        items: [{ priceId: product.paddlePriceId, quantity: 1 }],
        ...(discountCode ? { discountCode } : {}),
        customData,
        settings: {
          displayMode: "overlay",
          variant: "one-page",
          successUrl: planet ? undefined : `${window.location.origin}/welcome?product=${encodeURIComponent(product.id)}`,
        },
      });
    } catch (checkoutError) {
      const message =
        checkoutError instanceof Error
          ? checkoutError.message
          : "Unable to start checkout. Please try again.";
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  if (!product) {
    return (
      <main style={styles.main}>
        <section style={styles.card}>
          <h1 style={styles.title}>Product not found</h1>
          <p style={styles.text}>The checkout page you requested does not exist.</p>
          <Link href="/store" style={styles.secondaryBtn}>Back to store</Link>
        </section>
      </main>
    );
  }

  return (
    <main style={styles.main}>
      <section style={styles.card}>
        <p style={styles.kicker}>Secure checkout</p>
        <h1 style={styles.title}>{product.name}</h1>
        <p style={styles.price}>{product.priceLabel}</p>
        <p style={styles.text}>{product.description}</p>
        <p style={styles.note}>
          {UNAVAILABLE_PRODUCT_IDS.has(product.id)
            ? "This product is coming soon and is not available for checkout yet."
            : "A secure Paddle one-page overlay will open to complete payment."}
        </p>

        {discountCode && (
          <p style={styles.discountApplied}>Discount code ready: {discountCode}</p>
        )}

        {error && <p style={styles.error}>{error}</p>}

        <div style={styles.actions}>
          <button
            onClick={handleCheckout}
            style={styles.primaryBtn}
            disabled={loading || UNAVAILABLE_PRODUCT_IDS.has(product.id)}
          >
            {loading ? "Starting checkout..." : "Continue to checkout"}
          </button>
          <Link href="/store" style={styles.secondaryBtn}>Back to store</Link>
        </div>
      </section>
    </main>
  );
}

const styles: Record<string, React.CSSProperties> = {
  main: {
    minHeight: "100vh",
    display: "grid",
    placeItems: "center",
    padding: "24px",
    background: "#f8fbff",
    color: "#0a0f1e",
    fontFamily: "DM Sans, system-ui, sans-serif",
  },
  card: {
    width: "100%",
    maxWidth: "680px",
    background: "#ffffff",
    border: "1px solid #dde3ed",
    borderRadius: "16px",
    padding: "36px",
    boxShadow: "0 12px 40px rgba(20, 82, 179, 0.08)",
  },
  kicker: {
    margin: 0,
    marginBottom: "10px",
    fontSize: "12px",
    letterSpacing: "0.12em",
    textTransform: "uppercase",
    color: "#1a6fe8",
  },
  title: {
    margin: 0,
    marginBottom: "10px",
    fontSize: "30px",
    lineHeight: 1.2,
  },
  price: {
    margin: 0,
    marginBottom: "14px",
    fontSize: "20px",
    fontWeight: 700,
    color: "#1452b3",
  },
  text: {
    margin: 0,
    marginBottom: "10px",
    color: "#4a5568",
    lineHeight: 1.6,
  },
  note: {
    margin: 0,
    marginBottom: "24px",
    color: "#4a5568",
    fontSize: "14px",
  },
  discountApplied: {
    margin: 0,
    marginBottom: "16px",
    color: "#1452b3",
    fontSize: "14px",
    fontWeight: 700,
  },
  error: {
    margin: 0,
    marginBottom: "16px",
    color: "#b91c1c",
    fontSize: "14px",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "12px",
  },
  primaryBtn: {
    border: "none",
    borderRadius: "10px",
    background: "#1a6fe8",
    color: "#ffffff",
    padding: "12px 18px",
    fontSize: "14px",
    fontWeight: 700,
    cursor: "pointer",
  },
  secondaryBtn: {
    border: "1px solid #1452b3",
    borderRadius: "10px",
    color: "#1452b3",
    textDecoration: "none",
    padding: "12px 18px",
    fontSize: "14px",
    fontWeight: 700,
  },
};
