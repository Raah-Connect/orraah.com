"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

const POLL_INTERVAL_MS = 3000;
const EXPIRY_WARNING_MS = 2 * 60 * 1000;

type ClaimStatus = "processing" | "issued" | "claiming" | "claimed" | "unknown";
type DownloadKind = "keyfile" | "passport";

type PlanetClaim = {
  index: number;
  patp: string;
  status: ClaimStatus;
  keyfilePath: string | null;
  passportPath: string | null;
};

type ClaimState = {
  status: ClaimStatus;
  quantity: number | null;
  completed: boolean;
  planets: PlanetClaim[];
};

type ClaimSession = {
  token: string;
  expiresAtMs: number;
};

function normalizeStatus(value: unknown): ClaimStatus {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "processing" ||
    normalized === "issued" ||
    normalized === "claiming" ||
    normalized === "claimed"
    ? normalized
    : "unknown";
}

function readPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function readDownloadPath(row: Record<string, unknown>, kind: DownloadKind): string | null {
  const downloads =
    row.downloads && typeof row.downloads === "object"
      ? (row.downloads as Record<string, unknown>)
      : null;
  const snakeCaseKey = kind === "keyfile" ? "keyfile_path" : "passport_path";
  const camelCaseKey = kind === "keyfile" ? "keyfilePath" : "passportPath";
  return (
    readPath(downloads?.[kind]) ||
    readPath(row[kind]) ||
    readPath(row[camelCaseKey]) ||
    readPath(row[snakeCaseKey]) ||
    (kind === "passport" ? readPath(row.downloadPath) || readPath(row.download_path) : null)
  );
}

function parseClaimState(payload: unknown): ClaimState | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.planets)) return null;

  const rawQuantity = Number(record.quantity);
  const quantity =
    Number.isFinite(rawQuantity) && rawQuantity >= 0 ? Math.floor(rawQuantity) : null;
  const planets = record.planets.flatMap<PlanetClaim>((raw, index) => {
    if (!raw || typeof raw !== "object") return [];
    const row = raw as Record<string, unknown>;
    const rawIndex = Number(row.index);
    const patp = readPath(row.patp) ?? readPath(row.planet) ?? `planet-${index + 1}`;
    return [{
      index: Number.isFinite(rawIndex) && rawIndex > 0 ? rawIndex : index + 1,
      patp,
      status: normalizeStatus(row.status),
      keyfilePath: readDownloadPath(row, "keyfile"),
      passportPath: readDownloadPath(row, "passport"),
    }];
  });

  const completed =
    record.completed === true ||
    normalizeStatus(record.status) === "claimed" ||
    (quantity !== null && quantity > 0 && planets.length >= quantity &&
      planets.every((planet) => planet.keyfilePath && planet.passportPath));

  return {
    status: normalizeStatus(record.status),
    quantity,
    completed,
    planets,
  };
}

function fileNameFromDisposition(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]).replace(/[\\/:*?"<>|]/g, "_");
    } catch {
      return fallback;
    }
  }
  const quotedMatch = disposition.match(/filename="([^"]+)"/i);
  return quotedMatch?.[1]?.replace(/[\\/:*?"<>|]/g, "_") || fallback;
}

function fallbackFileName(planet: PlanetClaim, kind: DownloadKind): string {
  const name = planet.patp.replace(/^~/, "").replace(/[^a-zA-Z0-9._-]/g, "_");
  return kind === "passport" ? `${name}-passport.zip` : `${name}.key`;
}

export default function ClaimTxnClient({ txn }: { txn: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const exchangeStarted = useRef(false);
  const claimSession = useRef<ClaimSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [claim, setClaim] = useState<ClaimState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [expiryWarning, setExpiryWarning] = useState(false);
  const [activeDownload, setActiveDownload] = useState<string | null>(null);
  const [bootPlanet, setBootPlanet] = useState<string | null>(null);

  const setTokenExpired = useCallback(() => {
    claimSession.current = null;
    setExpired(true);
    setError(null);
    setLoading(false);
  }, []);

  const loadStatus = useCallback(async (session: ClaimSession, quiet = false) => {
    if (Date.now() >= session.expiresAtMs) {
      setTokenExpired();
      return;
    }
    if (!quiet) setLoading(true);

    try {
      const response = await fetch(
        `/api/claim/${encodeURIComponent(txn)}/status`,
        {
          method: "GET",
          cache: "no-store",
          headers: { Authorization: `Bearer ${session.token}` },
        }
      );

      if (response.status === 401) {
        setTokenExpired();
        return;
      }
      if (response.status === 404) {
        setClaim(null);
        setError(null);
        return;
      }
      if (!response.ok) {
        setError("The claim service is unavailable right now. Please retry.");
        return;
      }

      const parsed = parseClaimState(await response.json());
      if (!parsed) {
        setError("Your order fulfillment is not available yet. Please retry shortly.");
        return;
      }
      setClaim(parsed);
      setError(null);
    } catch {
      setError("Unable to reach the claim service. Check your connection and retry.");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [setTokenExpired, txn]);

  useEffect(() => {
    if (exchangeStarted.current) return;
    exchangeStarted.current = true;

    const recoveryToken = searchParams.get("recovery")?.trim() ?? "";
    const cleanUrl = `/claim/${encodeURIComponent(txn)}`;
    if (typeof window !== "undefined" && window.location.search.includes("recovery=")) {
      router.replace(cleanUrl, { scroll: false });
    }

    let proof: string | null = null;
    if (!recoveryToken) {
      try {
        proof = sessionStorage.getItem(`planet-proof:${txn}`);
        sessionStorage.removeItem(`planet-proof:${txn}`);
      } catch {
        // Use the email link if storage is unavailable.
      }
    }
    if (!recoveryToken && !proof) {
      queueMicrotask(() => {
        setError("This claim link is missing its recovery token. Reopen the original email link.");
        setLoading(false);
      });
      return;
    }

    void (async () => {
      try {
        const exchange = () => fetch(proof ? "/api/claim/checkout" : "/api/claim/recovery", {
          method: "POST",
          cache: "no-store",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ transactionId: txn, recoveryToken, proof }),
        });

        let response = await exchange();
        for (let attempt = 0; proof && response.status === 409 && attempt < 12; attempt++) {
          await new Promise(resolve => window.setTimeout(resolve, 2500));
          response = await exchange();
        }
        if (proof && !response.ok) {
          setError("Your purchase is complete. Open the secure link in your email to download your planet credentials.");
          return;
        }

        if (response.status === 401) {
          setError("This recovery link is invalid or has expired. Open the original email link again.");
          return;
        }
        if (response.status === 404) {
          setError("Your planet order is not ready yet. Reload after fulfillment completes.");
          return;
        }
        if (!response.ok) {
          setError("Unable to open this claim. Please retry or contact support.");
          return;
        }

        const payload = await response.json() as { token?: unknown; expiresAt?: unknown };
        const token = readPath(payload.token);
        const expiresAtMs =
          typeof payload.expiresAt === "string" ? Date.parse(payload.expiresAt) : Number.NaN;
        if (!token || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
          setError("The claim session was incomplete or expired. Reopen the original email link.");
          return;
        }

        const session = { token, expiresAtMs };
        claimSession.current = session;
        await loadStatus(session);
      } catch {
        setError("Unable to open this claim. Check your connection and open the secure link in your email.");
      } finally {
        setLoading(false);
      }
    })();
  }, [loadStatus, router, searchParams, txn]);

  useEffect(() => {
    const session = claimSession.current;
    if (!session) return;

    const updateExpiry = () => {
      const remaining = session.expiresAtMs - Date.now();
      if (remaining <= 0) {
        setTokenExpired();
      } else if (remaining <= EXPIRY_WARNING_MS) {
        setExpiryWarning(true);
      }
    };
    updateExpiry();
    const timer = window.setInterval(updateExpiry, 15_000);
    return () => window.clearInterval(timer);
  }, [loading, setTokenExpired]);

  const incomplete =
    claim !== null &&
    (!claim.completed ||
      (claim.quantity !== null && claim.planets.length < claim.quantity) ||
      claim.status === "processing" ||
      claim.status === "claiming");

  useEffect(() => {
    if (expired || (!incomplete && claim !== null)) return;
    const timer = window.setInterval(() => {
      const session = claimSession.current;
      if (session) void loadStatus(session, true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [claim, expired, incomplete, loadStatus]);

  const downloadAsset = useCallback(async (
    planet: PlanetClaim,
    kind: DownloadKind,
    showBootInstructions = false
  ) => {
    const session = claimSession.current;
    const path = kind === "keyfile" ? planet.keyfilePath : planet.passportPath;
    if (!path) return;
    if (!session || Date.now() >= session.expiresAtMs) {
      setTokenExpired();
      return;
    }

    const downloadId = `${planet.index}-${kind}`;
    setActiveDownload(downloadId);
    if (showBootInstructions) setBootPlanet(null);
    setError(null);
    try {
      const response = await fetch("/api/claim/download", {
        method: "POST",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ path }),
      });

      if (response.status === 401) {
        setTokenExpired();
        return;
      }
      if (response.status === 404 || response.status === 409) {
        setError("That credential is not ready yet. Fulfillment is still in progress; try again shortly.");
        return;
      }
      if (!response.ok) {
        setError("The download failed. Please retry.");
        return;
      }

      const blob = await response.blob();
      const fileName = fileNameFromDisposition(
        response.headers.get("content-disposition"),
        fallbackFileName(planet, kind)
      );
      const objectUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(objectUrl), 0);
      if (showBootInstructions) setBootPlanet(planet.patp);
    } catch {
      setError("The download could not be completed. Check your connection and retry.");
    } finally {
      setActiveDownload(null);
    }
  }, [setTokenExpired]);

  if (expired) {
    return (
      <ClaimShell>
        <p style={styles.error}>
          Your secure claim session expired. Reopen the original recovery email link to continue.
        </p>
      </ClaimShell>
    );
  }

  return (
    <ClaimShell>
      {loading ? <p style={styles.text}>Securely opening your planet credentials...</p> : null}

      {claim ? (
        <>
          <p style={styles.text}>
            {incomplete
              ? "Some credentials are still being prepared. Available files can be downloaded now; the remaining files will appear automatically."
              : "Download and store every credential file securely."}
          </p>
          {claim.planets.length === 0 ? (
            <p style={styles.notice}>No planets are ready yet. This page will refresh automatically.</p>
          ) : (
            <ul style={styles.list}>
              {claim.planets.map((planet) => (
                <li key={`${planet.index}-${planet.patp}`} style={styles.listItem}>
                  <div style={styles.planetTitle}>
                    <span>{planet.patp}</span>
                    <span style={styles.planetMeta}>#{planet.index}</span>
                  </div>
                  <div style={styles.downloadActions}>
                    {planet.keyfilePath ? (
                      <button
                        style={styles.primaryButton}
                        disabled={activeDownload !== null}
                        onClick={() => void downloadAsset(planet, "keyfile", true)}
                      >
                        Download keyfile for Orraah
                      </button>
                    ) : null}
                    {(["keyfile", "passport"] as const).map((kind) => {
                      const available = kind === "keyfile" ? planet.keyfilePath : planet.passportPath;
                      const id = `${planet.index}-${kind}`;
                      return available ? (
                        <button
                          key={kind}
                          style={kind === "passport" ? styles.primaryButton : styles.secondaryButton}
                          disabled={activeDownload === id}
                          onClick={() => void downloadAsset(planet, kind)}
                        >
                          {activeDownload === id
                            ? "Preparing..."
                            : kind === "passport" ? "Download passport" : "Download keyfile"}
                        </button>
                      ) : (
                        <span key={kind} style={styles.pending}>
                          {kind === "passport" ? "Passport" : "Keyfile"} pending
                        </span>
                      );
                    })}
                  </div>
                  {bootPlanet === planet.patp ? (
                    <p role="status" style={styles.notice}>
                      Once the download finishes, open Orraah Urbit Ship Manager. Use the
                      downloaded keyfile to boot {planet.patp}.
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : null}

      {!loading && error ? <p style={styles.error}>{error}</p> : null}
      {!loading && !claim && !error ? (
        <p style={styles.notice}>Fulfillment is still processing. This page will check again.</p>
      ) : null}
      {claim && incomplete ? (
        <button
          style={styles.refreshButton}
          onClick={() => {
            const session = claimSession.current;
            if (session) void loadStatus(session);
          }}
        >
          Refresh status
        </button>
      ) : null}
      {expiryWarning ? (
        <p style={styles.notice}>
          This claim session expires soon. Reopen the original recovery email link if downloads are interrupted.
        </p>
      ) : null}
    </ClaimShell>
  );
}

function ClaimShell({ children }: { children: React.ReactNode }) {
  return (
    <main style={styles.main}>
      <section style={styles.card}>
        <p style={styles.kicker}>Planet claim</p>
        <h1 style={styles.heading}>Claim your credentials</h1>
        {children}
        <Link href="/store" style={styles.link}>Back to store</Link>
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
    fontFamily: "DM Sans, Segoe UI, Helvetica, Arial, sans-serif",
  },
  card: {
    width: "100%",
    maxWidth: "760px",
    borderRadius: "16px",
    border: "1px solid #dde3ed",
    background: "#ffffff",
    padding: "32px",
  },
  kicker: {
    margin: 0,
    marginBottom: "10px",
    fontSize: "12px",
    letterSpacing: "0.1em",
    textTransform: "uppercase",
    color: "#1a6fe8",
  },
  heading: {
    margin: 0,
    marginBottom: "14px",
    fontSize: "32px",
    lineHeight: 1.2,
    fontFamily: "Syne, Segoe UI, Helvetica, Arial, sans-serif",
  },
  text: {
    margin: 0,
    marginBottom: "16px",
    color: "#4a5568",
    lineHeight: 1.6,
  },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gap: "12px",
  },
  listItem: {
    border: "1px solid #dde3ed",
    borderRadius: "12px",
    padding: "14px",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "14px",
    flexWrap: "wrap",
  },
  planetTitle: {
    fontFamily: "DM Mono, monospace",
    display: "flex",
    gap: "8px",
    alignItems: "center",
  },
  planetMeta: {
    color: "#4a5568",
    fontSize: "12px",
  },
  downloadActions: {
    display: "flex",
    gap: "8px",
    flexWrap: "wrap",
    alignItems: "center",
  },
  primaryButton: {
    border: "none",
    borderRadius: "10px",
    background: "#1a6fe8",
    color: "#ffffff",
    fontSize: "14px",
    fontWeight: 700,
    padding: "10px 14px",
    cursor: "pointer",
  },
  secondaryButton: {
    border: "1px solid #1452b3",
    borderRadius: "10px",
    background: "transparent",
    color: "#1452b3",
    fontSize: "14px",
    fontWeight: 700,
    padding: "10px 14px",
    cursor: "pointer",
  },
  refreshButton: {
    marginTop: "12px",
    border: "1px solid #1452b3",
    borderRadius: "10px",
    background: "#ffffff",
    color: "#1452b3",
    padding: "10px 14px",
    fontWeight: 700,
    cursor: "pointer",
  },
  pending: {
    color: "#64748b",
    fontSize: "13px",
  },
  error: {
    marginTop: "12px",
    marginBottom: "12px",
    color: "#b91c1c",
  },
  notice: {
    marginTop: "12px",
    marginBottom: "12px",
    padding: "10px 12px",
    borderRadius: "8px",
    background: "#eff6ff",
    color: "#1452b3",
    lineHeight: 1.5,
  },
  link: {
    display: "inline-flex",
    marginTop: "16px",
    color: "#1452b3",
    textDecoration: "none",
    fontWeight: 700,
  },
};
