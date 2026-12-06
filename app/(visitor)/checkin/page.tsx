import Link from "next/link";
import { Footer } from "@/components/shared/footer";
import { Navbar } from "@/components/shared/navbar";
import { SectionHeading } from "@/components/shared/section-heading";
import { CheckinForm } from "@/components/visitor/checkin-form";
import { getVenues } from "@/lib/repository";

export default async function VisitorCheckinPage() {
  const venues = await getVenues();

  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <main className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <SectionHeading
          eyebrow="Visitor Check-in"
          title="Deposit belongings at the counter"
          description="Walk to a staffed SafeTag counter — staff check in your phone or bag, give you a QR receipt with a printed slip, and return it after an ID check."
        />
        <p className="mt-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-900">
          Online check-in se saman jama nahi hota — saman counter par jama hota hai. Paas ka counter dhoondhein:{" "}
          <Link href="/find-counter" className="underline">Counter dhoondhein →</Link>
        </p>
        <div className="mt-10">
          <CheckinForm venues={venues.filter((venue) => venue.isApproved)} />
        </div>
      </main>
      <Footer />
    </div>
  );
}
