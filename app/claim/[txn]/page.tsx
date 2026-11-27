import type { Metadata } from "next";
import ClaimTxnClient from "./ClaimTxnClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Claim your planet",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function ClaimTxnPage({
  params,
}: {
  params: Promise<{ txn: string }>;
}) {
  const { txn } = await params;
  return <ClaimTxnClient txn={txn} />;
}
