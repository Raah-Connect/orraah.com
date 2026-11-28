"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";

const POLL_INTERVAL_MS = 3000;
const TOKEN_RETRY_INTERVAL_MS = 5000;
const TOKEN_RETRY_MAX_MS = 5 * 60 * 1000;
const TOKEN_RETRY_MAX_ATTEMPTS = Math.floor(TOKEN_RETRY_MAX_MS / TOKEN_RETRY_INTERVAL_MS);
const GENERIC_NOT_FOUND_MESSAGE =
  "We couldn't find a claim for this link yet. If checkout just completed, please wait a moment and retry.";

type ClaimStatus = "unknown" | "processing" | "issued" | "claiming" | "claimed";

type PlanetClaim = {
  index: number;
  patp: string;
  status: ClaimStatus;
  downloadPath: string | null;
  passportPath: string | null;
  keyfilePath: string | null;
  claimedAt: string | null;
};

type ParsedStatus = {
  status: ClaimStatus;
  planets: PlanetClaim[];
};

type DownloadKind = "passport" | "keyfile";

function normalizeClaimStatus(raw: unknown): ClaimStatus {
  const normalized = String(raw ?? "").toLowerCase();
  if (
    normalized === "unknown" ||
    normalized === "processing" ||
    normalized === "issued" ||
    normalized === "claiming" ||
    normalized === "claimed"
  ) {
    return normalized;
  }
  return "unknown";
}

function normalizePatp(value: unknown, fallbackIndex: number) {
  const patp = typeof value === "string" ? value.trim() : "";
  return patp || `planet-${fallbackIndex}`;
}

function normalizePlanets(payload: Record<string, unknown>): PlanetClaim[] {
  if (!Array.isArray(payload.planets)) return [];

  const parsedPlanets: PlanetClaim[] = [];

  for (let index = 0; index < payload.planets.length; index += 1) {
    const raw = payload.planets[index];
    if (!raw || typeof raw !== "object") continue;

    const row = raw as Record<string, unknown>;
    const parsedIndex = Number(row.index ?? index + 1);
    const downloads =
      row.downloads && typeof row.downloads === "object"
        ? (row.downloads as Record<string, unknown>)
        : null;

    const passportPath =
      (typeof downloads?.passport === "string" && downloads.passport.trim()) || null;
    const keyfilePath =
      (typeof downloads?.keyfile === "string" && downloads.keyfile.trim()) || null;
    const downloadPathValue =
      (typeof row.downloadPath === "string" && row.downloadPath.trim()) ||
      (typeof row.download_path === "string" && row.download_path.trim()) ||
      (typeof row.passportPath === "string" && row.passportPath.trim()) ||
      (typeof row.passport_path === "string" && row.passport_path.trim()) ||
      "";

    parsedPlanets.push({
      index: Number.isFinite(parsedIndex) && parsedIndex > 0 ? parsedIndex : index + 1,
      patp: normalizePatp(row.patp ?? row.planet, index + 1),
      status: normalizeClaimStatus(row.status),
      downloadPath: downloadPathValue || null,
      passportPath: passportPath ?? downloadPathValue ?? null,
      keyfilePath,
      claimedAt:
        (typeof row.claimedAt === "string" && row.claimedAt) ||
        (typeof row.claimed_at === "string" && row.claimed_at) ||
        null,
    });
  }

  return parsedPlanets;
}

function parseStatusPayload(payload: unknown): ParsedStatus {
  if (!payload || typeof payload !== "object") {
    return { status: "unknown", planets: [] };
  }

  const record = payload as Record<string, unknown>;
  return {
    status: normalizeClaimStatus(record.status),
    planets: normalizePlanets(record),
  };
}

function parseFileNameFromDisposition(disposition: string | null, fallback: string) {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    return decodeURIComponent(utf8Match[1]);
  }
  const quotedMatch = disposition.match(/filename="([^"]+)"/i);
  if (quotedMatch?.[1]) return quotedMatch[1];
  return fallback;
}

export default function ClaimTxnClient({ txn }: { txn: string }) {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<ClaimStatus>("processing");
  const [planets, setPlanets] = useState<PlanetClaim[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [retryInfo, setRetryInfo] = useState<string | null>(null);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [retryCountdownSec, setRetryCountdownSec] = useState(0);
  const [activePlanetIndex, setActivePlanetIndex] = useState<number | null>(null);
  const [claimToken, setClaimToken] = useState<string>("");

  const canPoll = status === "processing" || status === "claiming";
  const apiConfigured = true;
  const showProgressPanel = loading || status === "processing" || Boolean(retryInfo);
  const progressAttempt = Math.min(
    Math.max(retryAttempt, showProgressPanel ? 1 : 0),
    TOKEN_RETRY_MAX_ATTEMPTS
  );
  const progressWidthPct = Math.min((progressAttempt / TOKEN_RETRY_MAX_ATTEMPTS) * 100, 100);

  async function waitWithCountdown(seconds: number) {
    for (let remaining = seconds; remaining > 0; remaining -= 1) {
      setRetryCountdownSec(remaining);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    setRetryCountdownSec(0);
  }

  const mintClaimToken = useCallback(async () => {
    const startedAt = Date.now();

    let attempt = 0;
    while (Date.now() - startedAt < TOKEN_RETRY_MAX_MS) {
      attempt += 1;
      setRetryAttempt(attempt);
      const response = await fetch("/api/claim/token", {
        method: "POST",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          transactionId: txn,
        }),
      });

      if (response.status === 404) {
        setRetryInfo("Claim still processing.");
        await waitWithCountdown(TOKEN_RETRY_INTERVAL_MS / 1000);
        continue;
      }

      if (!response.ok) {
        setRetryInfo(null);
        setRetryAttempt(0);
        setRetryCountdownSec(0);
        throw new Error(`claim_token_failed_${response.status}`);
      }

      const { token, expiresAt } = await response.json();
      if (typeof token !== "string" || !token.trim()) {
        setRetryInfo(null);
        setRetryAttempt(0);
        setRetryCountdownSec(0);
        throw new Error("claim_token_missing");
      }
      if (typeof expiresAt !== "string" || !expiresAt.trim()) {
        setRetryInfo(null);
        setRetryAttempt(0);
        setRetryCountdownSec(0);
        throw new Error("claim_token_expiry_missing");
      }

      const normalizedToken = token.trim();
      setClaimToken(normalizedToken);
      setRetryInfo(null);
      setRetryAttempt(0);
      setRetryCountdownSec(0);
      return normalizedToken;
    }

    setRetryInfo(null);
    setRetryAttempt(0);
    setRetryCountdownSec(0);
    throw new Error("claim_token_timeout");
  }, [txn]);

  const loadStatus = useCallback(
    async (showSpinner = false, overrideToken?: string) => {
      if (!apiConfigured) {
        setStatus("unknown");
        setPlanets([]);
        setError("Claim service is not configured.");
        setLoading(false);
        return;
      }
      if (showSpinner) {
        setLoading(true);
      }
      setError(null);

      try {
        const bearerToken = overrideToken || claimToken || (await mintClaimToken());
        const statusUrl = `/api/claim/${encodeURIComponent(txn)}/status`;
        const response = await fetch(statusUrl, {
          method: "GET",
          cache: "no-store",
          headers: {
            Authorization: `Bearer ${bearerToken}`,
          },
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          setStatus("unknown");
          setPlanets([]);
          return;
        }

        const parsed = parseStatusPayload(payload);
        setStatus(parsed.status);
        setPlanets(parsed.planets);
      } catch {
        setError("Unable to load your claim status right now.");
      } finally {
        setLoading(false);
      }
    },
    [apiConfigured, claimToken, mintClaimToken, txn]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadStatus(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadStatus]);

  useEffect(() => {
    if (!canPoll || !apiConfigured) return;
    const timer = window.setInterval(() => {
      void loadStatus(false);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [apiConfigured, canPoll, loadStatus]);

  const downloadPlanetAsset = useCallback(async (planet: PlanetClaim, kind: DownloadKind) => {
    if (!apiConfigured) {
      setError("Claim service is not configured.");
      return;
    }
    setActivePlanetIndex(planet.index);
    setError(null);

    try {
      const bearerToken = claimToken || (await mintClaimToken());
      const normalizedPatp = planet.patp.replace(/^~/, "");
      const defaultPath =
        kind === "passport"
          ? `/api/claim/${encodeURIComponent(txn)}/${encodeURIComponent(normalizedPatp)}/passport`
          : `/api/claim/${encodeURIComponent(txn)}/${encodeURIComponent(normalizedPatp)}/keyfile`;
      const downloadUrl = `${defaultPath}?fresh=${Date.now()}-${crypto.randomUUID()}`;
      const response = await fetch(downloadUrl, {
        method: "GET",
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
      });
      if (!response.ok) {
        throw new Error(`download_failed_${response.status}`);
      }

      const blob = await response.blob();
      const fallbackName =
        kind === "passport"
          ? `${planet.patp.replace(/^~/, "")}-passport.zip`
          : `${planet.patp.replace(/^~/, "")}.key`;
      const fileName = parseFileNameFromDisposition(
        response.headers.get("content-disposition"),
        fallbackName
      );

      const objectUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.URL.revokeObjectURL(objectUrl);
      await loadStatus(false, bearerToken);
    } catch {
      setError("We couldn't complete that download. Please retry.");
    } finally {
      setActivePlanetIndex(null);
    }
  }, [apiConfigured, claimToken, loadStatus, mintClaimToken, txn]);

  const content = useMemo(() => {
    if (loading) {
      return <p style={styles.text}>Checking your claim status...</p>;
    }

    if (status === "unknown") {
      return (
        <>
          <p style={styles.text}>{GENERIC_NOT_FOUND_MESSAGE}</p>
          <button style={styles.secondaryButton} onClick={() => void loadStatus(true)}>
            Retry
          </button>
        </>
      );
    }

    if (status === "processing") {
      return (
        <>
          <p style={styles.text}>
            Your order is processing. We&apos;re preparing your planet package now.
          </p>
          <button style={styles.secondaryButton} onClick={() => void loadStatus(true)}>
            Refresh
          </button>
        </>
      );
    }

    if (status === "claimed") {
      return <p style={styles.text}>This order has already been claimed.</p>;
    }

    return (
      <>
        <p style={styles.text}>
          Download each planet passport below. Check your downloads folder before closing this
          page.
        </p>
        <ul style={styles.list}>
          {planets.map((planet) => {
            const claimed = planet.status === "claimed" || Boolean(planet.claimedAt);
            return (
              <li key={`${planet.index}-${planet.patp}`} style={styles.listItem}>
                <div style={styles.planetTitle}>
                  <span>{planet.patp}</span>
                  <span style={styles.planetMeta}>#{planet.index}</span>
                </div>
                <div>
                  {claimed ? (
                    <span style={styles.claimedText}>Already claimed</span>
                  ) : (
                    <div style={styles.downloadActions}>
                      <button
                        style={styles.primaryButton}
                        disabled={activePlanetIndex === planet.index}
                        onClick={() => void downloadPlanetAsset(planet, "passport")}
                      >
                        {activePlanetIndex === planet.index ? "Preparing..." : "Passport"}
                      </button>
                      <button
                        style={styles.secondaryButton}
                        disabled={activePlanetIndex === planet.index}
                        onClick={() => void downloadPlanetAsset(planet, "keyfile")}
                      >
                        {activePlanetIndex === planet.index ? "Preparing..." : "Key file"}
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </>
    );
  }, [activePlanetIndex, loading, planets, status, loadStatus, downloadPlanetAsset]);

  return (
    <main style={styles.main}>
      <section style={styles.card}>
        <p style={styles.kicker}>Planet claim</p>
        <h1 style={styles.heading}>Claim your purchase</h1>
        {content}
        {showProgressPanel ? (
          <div style={styles.retryPanel}>
            <p style={styles.info}>{retryInfo ?? "Preparing your claim status..."}</p>
            <p style={styles.retryText}>Attempt {progressAttempt} of {TOKEN_RETRY_MAX_ATTEMPTS}</p>
            <p style={styles.retryText}>
              {retryInfo ? `Retrying in ${retryCountdownSec || 5}s` : "Checking now..."}
            </p>
            <div style={styles.progressTrack}>
              <div
                style={{
                  ...styles.progressFill,
                  width: `${progressWidthPct}%`,
                }}
              />
            </div>
          </div>
        ) : null}
        {error ? <p style={styles.error}>{error}</p> : null}
        <Link href="/store" style={styles.link}>
          Back to store
        </Link>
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
    marginBottom: "8px",
  },
  downloadActions: {
    display: "flex",
    gap: "8px",
    flexWrap: "wrap",
  },
  claimedText: {
    color: "#1452b3",
    fontWeight: 700,
    fontSize: "14px",
  },
  error: {
    marginTop: "12px",
    marginBottom: "12px",
    color: "#b91c1c",
  },
  info: {
    marginTop: "12px",
    marginBottom: "8px",
    color: "#1452b3",
  },
  retryPanel: {
    marginTop: "4px",
    marginBottom: "12px",
  },
  retryText: {
    margin: 0,
    marginBottom: "6px",
    color: "#1452b3",
    fontSize: "13px",
    fontFamily: "DM Mono, monospace",
  },
  progressTrack: {
    width: "100%",
    maxWidth: "320px",
    height: "8px",
    borderRadius: "999px",
    background: "#dbeafe",
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: "999px",
    background: "#1a6fe8",
    transition: "width 0.2s ease",
  },
  link: {
    display: "inline-flex",
    marginTop: "10px",
    color: "#1452b3",
    textDecoration: "none",
    fontWeight: 700,
  },
};
