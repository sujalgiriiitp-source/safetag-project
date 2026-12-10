import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { ThermalReceipt } from "@/components/print/thermal-receipt";
import { getPublicReceiptByTokenId, getVenueById, toPublicReceiptVenue } from "@/lib/repository";
import { checkPublicReceiptLimit, clientIpFromHeaders } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type ReceiptPrintPageProps = {
  params: Promise<{
    tokenId?: string;
  }>;
};

export default async function ReceiptPrintPage({ params }: ReceiptPrintPageProps) {
  // Public by bearer token, same as the receipt page: the tokenId itself is
  // the credential — no login. The receipt card links here ("Print again").
  // Same masked-only rule as the receipt page: only the public receipt view
  // reaches the client, never the full deposit.
  const ip = clientIpFromHeaders(await headers());
  if (!(await checkPublicReceiptLimit(ip))) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-white px-6 text-center text-black">
        <div>
          <h1 className="text-xl font-bold">Too many requests</h1>
          <p className="mt-2">Please wait a minute and try opening your receipt link again.</p>
        </div>
      </main>
    );
  }
  const tokenId = (await params).tokenId?.trim();
  if (!tokenId) notFound();

  const deposit = await getPublicReceiptByTokenId(tokenId);
  if (!deposit) notFound();

  const venue = await getVenueById(deposit.venueId);
  if (!venue) notFound();

  return (
    <main className="min-h-screen bg-white text-black">
      <ThermalReceipt deposit={deposit} venue={toPublicReceiptVenue(venue)} />
    </main>
  );
}
