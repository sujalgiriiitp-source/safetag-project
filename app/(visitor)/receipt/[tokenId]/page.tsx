import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { Footer } from "@/components/shared/footer";
import { Navbar } from "@/components/shared/navbar";
import { ReceiptCard } from "@/components/visitor/receipt-card";
import { getDepositByTokenId, getVenueById } from "@/lib/repository";
import { isDemoMode } from "@/lib/demo-mode";
import { PUBLIC_RECEIPT_LIMIT, checkRateLimit, clientIpFromHeaders } from "@/lib/rate-limit";
export const dynamic = "force-dynamic";

export default async function ReceiptPage({ params }: { params: Promise<{ tokenId: string }> }) {
  // Public by bearer token: the tokenId itself is the credential — no login.
  // Guessing is slowed by per-IP rate limiting (see lib/rate-limit.ts).
  const ip = clientIpFromHeaders(await headers());
  if (!checkRateLimit(`public-receipt:${ip}`, PUBLIC_RECEIPT_LIMIT.max, PUBLIC_RECEIPT_LIMIT.windowMs)) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <main className="mx-auto max-w-md px-6 py-10 text-center">
          <h1 className="text-xl font-bold text-slate-900">Too many requests</h1>
          <p className="mt-2 text-slate-600">Please wait a minute and try opening your receipt link again.</p>
        </main>
        <Footer />
      </div>
    );
  }
  const deposit = await getDepositByTokenId((await params).tokenId);
  if (!deposit) notFound();

  const venue = await getVenueById(deposit.venueId);
  if (!venue) notFound();

  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <main className="min-h-screen bg-gradient-to-b from-slate-50 to-white px-6 py-10">
        <ReceiptCard deposit={deposit} venue={venue} demoMode={isDemoMode()} />
      </main>
      <Footer />
    </div>
  );
}
