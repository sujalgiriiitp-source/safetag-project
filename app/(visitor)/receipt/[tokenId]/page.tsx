import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { Footer } from "@/components/shared/footer";
import { Navbar } from "@/components/shared/navbar";
import { ReceiptCard } from "@/components/visitor/receipt-card";
import { getPublicReceiptByTokenId, getVenueById, toPublicReceiptVenue } from "@/lib/repository";
import { isDemoMode } from "@/lib/demo-mode";
import { checkPublicReceiptLimit, clientIpFromHeaders } from "@/lib/rate-limit";
export const dynamic = "force-dynamic";

export default async function ReceiptPage({ params }: { params: Promise<{ tokenId: string }> }) {
  // Public by bearer token: the tokenId itself is the credential — no login.
  // Guessing is slowed by the shared Mongo-backed rate limit (with an
  // in-memory fallback when MongoDB is not configured). The page receives
  // only the masked public receipt view — full phone numbers, emails,
  // guardian contacts and photo URLs are never serialised to the client.
  const ip = clientIpFromHeaders(await headers());
  if (!(await checkPublicReceiptLimit(ip))) {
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
  const deposit = await getPublicReceiptByTokenId((await params).tokenId);
  if (!deposit) notFound();

  const venue = await getVenueById(deposit.venueId);
  if (!venue) notFound();

  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <main className="min-h-screen bg-gradient-to-b from-slate-50 to-white px-6 py-10">
        <ReceiptCard deposit={deposit} venue={toPublicReceiptVenue(venue)} demoMode={isDemoMode()} />
      </main>
      <Footer />
    </div>
  );
}
