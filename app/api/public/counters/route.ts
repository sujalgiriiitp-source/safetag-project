import { connectToDatabase } from "@/lib/mongodb";
import { isDemoMode } from "@/lib/demo-mode";
import { VenueModel } from "@/models/Venue";
import { OperationsModel } from "@/models/Pilot";

export const dynamic = "force-dynamic";

/**
 * Public, read-only counter directory for exam-centre travel help.
 * Returns ONLY approved venues (venue.isApproved AND operations.review
 * === "approved"). No emails, no internal fields, no unapproved venues.
 * Everything shown comes from the live database — nothing is hardcoded.
 */
export async function GET(request: Request) {
  try {
    if (isDemoMode()) return Response.json({ cities: [], counters: [] });
    await connectToDatabase();
    const url = new URL(request.url);
    const city = (url.searchParams.get("city") || "").trim();
    const q = (url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 100);

    const approvedIds = await OperationsModel.distinct("venueId", { review: "approved" });
    const venues = await VenueModel.find({ _id: { $in: approvedIds }, isApproved: true }).lean();
    const ops = await OperationsModel.find({ venueId: { $in: approvedIds }, review: "approved" }).lean();
    const opsByVenue = new Map<string, { nearbyCentres?: string[]; travelNote?: string }>(
      ops.map((o) => [String(o.venueId), o])
    );

    const all = venues.map((v) => {
      const op = opsByVenue.get(String(v._id));
      return {
        id: String(v._id),
        name: v.name,
        city: v.city,
        area: v.address,
        type: v.type,
        phone: v.contactPhone,
        nearbyCentres: (op?.nearbyCentres || []) as string[],
        travelNote: (op?.travelNote || "") as string
      };
    });

    const cities = [...new Set(all.map((c) => c.city))].sort((a, b) => a.localeCompare(b));

    let counters = all;
    if (city) counters = counters.filter((c) => c.city.toLowerCase() === city.toLowerCase());
    if (q) {
      counters = counters.filter((c) =>
        `${c.name} ${c.area} ${c.nearbyCentres.join(" ")}`.toLowerCase().includes(q)
      );
    }
    return Response.json({ cities, counters });
  } catch (error) {
    console.error(error);
    return Response.json({ error: "Counters unavailable. Please retry later." }, { status: 500 });
  }
}
