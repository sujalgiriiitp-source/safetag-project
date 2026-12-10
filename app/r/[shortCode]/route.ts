import { NextResponse } from "next/server";
import { getPublicReceiptByShortCode } from "@/lib/repository";
import { checkPublicReceiptLimit, clientIpFromHeaders } from "@/lib/rate-limit";
export const dynamic = "force-dynamic";

function resolveBaseUrl(request: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured;
  console.warn(
    "[safetag] NEXT_PUBLIC_APP_URL is not set — falling back to the request host for redirects. " +
      "Set NEXT_PUBLIC_APP_URL so QR codes and receipt links are absolute and scannable."
  );
  const host = request.headers.get("host");
  if (host) {
    const proto = request.headers.get("x-forwarded-proto") ?? "https";
    return `${proto}://${host}`;
  }
  return "http://localhost:3000";
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ shortCode: string }> }
) {
  const baseUrl = resolveBaseUrl(request);
  // Public by bearer token: the short code itself is the credential — no login.
  // Guessing is slowed by the shared Mongo-backed rate limit (with an
  // in-memory fallback when MongoDB is not configured). Only the masked
  // public receipt view is loaded — the redirect needs just the tokenId.
  const ip = clientIpFromHeaders(request.headers);
  if (!(await checkPublicReceiptLimit(ip))) {
    return new NextResponse("Too many requests. Please wait a minute and try again.", { status: 429 });
  }
  const deposit = await getPublicReceiptByShortCode((await params).shortCode);
  if (!deposit) {
    return NextResponse.redirect(new URL("/", baseUrl));
  }

  return NextResponse.redirect(new URL(`/receipt/${deposit.tokenId}`, baseUrl));
}
