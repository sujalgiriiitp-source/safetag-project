import { Footer } from "@/components/shared/footer";
import { Navbar } from "@/components/shared/navbar";
import { FindCounterExplorer } from "@/components/find-counter/find-counter-explorer";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Find a Counter Near Your Exam Centre — SafeTag",
  description:
    "Pick your city and exam centre, find a reviewed SafeTag counter nearby, call them for the route and fare, and leave your belongings safely while you write your exam.",
  alternates: {
    canonical: "/find-counter"
  }
};

export default function FindCounterPage() {
  return (
    <div className="min-h-screen bg-slate-50">
      <Navbar />
      <main className="mx-auto max-w-6xl px-6 py-8">
        <FindCounterExplorer />
      </main>
      <Footer />
    </div>
  );
}
