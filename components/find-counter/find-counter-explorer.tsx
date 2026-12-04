"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { GraduationCap, MapPin, Phone, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readApiJson } from "@/lib/api";
import { VENUE_TYPE_META } from "@/lib/constants";
import {
  CENTRE_TYPE_LABEL,
  PRAYAGRAJ_AREAS,
  PRAYAGRAJ_CENTRES,
  type PrayagrajCentre,
} from "@/lib/data/prayagraj-centres";
import type { VenueType } from "@/types";

type PublicCounter = {
  id: string;
  name: string;
  city: string;
  area: string;
  type: VenueType;
  phone: string;
  nearbyCentres: string[];
  travelNote: string;
};

/** WhatsApp needs digits only, with the India country code. */
function waNumber(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

/**
 * Does this counter serve this directory centre? A counter serves a centre
 * when the operator listed it (or a distinctive part of its name) in
 * nearbyCentres, or when the counter sits in the same area. Nothing else
 * counts as "nearby" — no invented distance.
 */
const STOPWORDS = new Set([
  "of",
  "the",
  "and",
  "institute",
  "college",
  "university",
  "degree",
  "girls",
  "inter",
  "school",
  "zone",
  "digital",
  "sam",
  "sri",
  "shri",
]);

function centreTokens(centre: PrayagrajCentre): string[] {
  return centre.name
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

function centreMatches(counter: PublicCounter, centre: PrayagrajCentre): boolean {
  const tokens = centreTokens(centre);
  const served = counter.nearbyCentres.some((entry) => {
    const s = entry.toLowerCase().trim();
    if (s.length < 3) return false;
    if (centre.name.toLowerCase().includes(s) || s.includes(centre.name.toLowerCase())) return true;
    return tokens.some((t) => s.includes(t));
  });
  const area = centre.area.toLowerCase();
  const counterArea = counter.area.toLowerCase();
  const sameArea = Boolean(counterArea) && (counterArea.includes(area) || area.includes(counterArea));
  return served || sameArea;
}

function CounterCard({ c, centreName }: { c: PublicCounter; centreName?: string }) {
  return (
    <article className="rounded-2xl border bg-white p-5 shadow-sm transition hover:-translate-y-1 hover:border-[#002858]/30 hover:shadow-lg">
      <h3 className="font-bold">{c.name}</h3>
      <p className="mt-2 flex items-start gap-2 text-sm text-slate-500">
        <MapPin className="mt-0.5 size-4 shrink-0 text-[#002858]" />
        {c.area} · {c.city} · {VENUE_TYPE_META[c.type]?.label || c.type}
      </p>
      {c.nearbyCentres.length > 0 && (
        <p className="mt-3 text-sm leading-6">
          <span className="font-bold">Serves: </span>
          {c.nearbyCentres.join(", ")}
        </p>
      )}
      {c.travelNote && (
        <p className="mt-2 rounded-xl bg-slate-50 p-3 text-sm leading-6 text-slate-600">
          <span className="font-bold">Kaise pahunchein: </span>
          {c.travelNote}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <Button asChild>
          <a href={`tel:${c.phone}`}>
            <Phone className="size-4" /> Call karein
          </a>
        </Button>
        <Button asChild variant="outline">
          <a
            href={`https://wa.me/${waNumber(c.phone)}?text=${encodeURIComponent(
              `Namaste! SafeTag counter — ${c.name}. Exam centre tak ka rasta aur saman jama karne ke baare mein poochna hai.`
            )}`}
            target="_blank"
            rel="noreferrer"
          >
            <MessageCircle className="size-4" /> WhatsApp
          </a>
        </Button>
        {centreName && (
          <Button asChild variant="outline">
            <a
              href={`https://wa.me/${waNumber(c.phone)}?text=${encodeURIComponent(
                `Namaste! Main ${centreName} mein [exam date] ko exam dene aa raha/rahi hoon. Rasta aur kiraya bata dein.`
              )}`}
              target="_blank"
              rel="noreferrer"
            >
              <MessageCircle className="size-4" /> Counter ko pehle se batayein
            </a>
          </Button>
        )}
      </div>
      <p className="mt-3 text-xs leading-5 text-slate-500">
        Wapsi ka rasta aur kiraya bhi counter se poochh sakte hain.
      </p>
      <p className="mt-1 text-xs leading-5 text-slate-400">
        Call par rasta aur kiraya confirm karein — kiraya samay ke saath badal sakta hai. Saman jama karne ke liye
        counter par ID card saath le aayein.
      </p>
    </article>
  );
}

export function FindCounterExplorer() {
  const [cities, setCities] = useState<string[]>([]);
  const [city, setCity] = useState("");
  const [q, setQ] = useState("");
  const [counters, setCounters] = useState<PublicCounter[]>([]);
  const [cityCounters, setCityCounters] = useState<PublicCounter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Prayagraj directory state.
  const [area, setArea] = useState("");
  const [centreSearch, setCentreSearch] = useState("");
  const [selectedCentre, setSelectedCentre] = useState<PrayagrajCentre | null>(null);
  const [showAllCityCounters, setShowAllCityCounters] = useState(false);

  const isDirectoryCity = city === "Prayagraj";

  // Cities that actually have counters — from the live database.
  useEffect(() => {
    let active = true;
    fetch("/api/public/counters")
      .then((r) => readApiJson<{ cities: string[]; counters: PublicCounter[] }>(r, "Counters unavailable"))
      .then((data) => {
        if (active) {
          setCities(data.cities);
          setLoading(false);
        }
      })
      .catch(() => {
        if (active) {
          setError("Counter list abhi load nahi ho rahi — thodi der baad retry karein.");
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // All counters for the chosen city — from the live database.
  useEffect(() => {
    if (!city) {
      setCityCounters([]);
      return;
    }
    let active = true;
    fetch(`/api/public/counters?${new URLSearchParams({ city })}`)
      .then((r) => readApiJson<{ cities: string[]; counters: PublicCounter[] }>(r, "Counters unavailable"))
      .then((data) => {
        if (active) setCityCounters(data.counters);
      })
      .catch(() => {
        if (active) setError("Counter list abhi load nahi ho rahi — thodi der baad retry karein.");
      });
    return () => {
      active = false;
    };
  }, [city]);

  // Free-text centre search for cities without a directory, from the live database.
  useEffect(() => {
    if (!city || isDirectoryCity) {
      setCounters([]);
      return;
    }
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ city });
      if (q.trim()) params.set("q", q.trim());
      fetch(`/api/public/counters?${params}`)
        .then((r) => readApiJson<{ cities: string[]; counters: PublicCounter[] }>(r, "Counters unavailable"))
        .then((data) => setCounters(data.counters))
        .catch(() => setError("Counter list abhi load nahi ho rahi — thodi der baad retry karein."));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [city, q, isDirectoryCity]);

  const noMatchFallback = Boolean(city && !isDirectoryCity && q.trim() && counters.length === 0);

  const filteredCentres = useMemo(() => {
    const s = centreSearch.trim().toLowerCase();
    return PRAYAGRAJ_CENTRES.filter(
      (c) =>
        (!area || c.area === area) &&
        (!s || c.name.toLowerCase().includes(s) || c.area.toLowerCase().includes(s))
    );
  }, [area, centreSearch]);

  const centresByArea = useMemo(() => {
    const groups = new Map<string, PrayagrajCentre[]>();
    for (const c of filteredCentres) {
      const list = groups.get(c.area) ?? [];
      list.push(c);
      groups.set(c.area, list);
    }
    return [...groups.entries()];
  }, [filteredCentres]);

  const matchedCounters = useMemo(
    () => (selectedCentre ? cityCounters.filter((c) => centreMatches(c, selectedCentre)) : []),
    [selectedCentre, cityCounters]
  );

  function pickCity(next: string) {
    setCity(next);
    setQ("");
    setArea("");
    setCentreSearch("");
    setSelectedCentre(null);
    setShowAllCityCounters(false);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold sm:text-4xl">Exam centre ke paas counter dhoondhein</h1>
        <p className="mt-3 max-w-3xl leading-7 text-slate-500">
          Naye sheher mein exam centre tak pahunchna mushkil hota hai — rasta poochne mein time lagta hai aur kiraya
          bhi zyada lag sakta hai. Apna city aur exam centre chunein, paas ka SafeTag counter milega. Counter ko call
          karein — wo rasta aur kiraya batayega — aur wahi counter aapka saman bhi sambhal kar rakhega.
        </p>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <p className="text-sm font-bold">Exam ke din ki aam salah</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-6 text-slate-600">
          <li>
            Exam se 2 ghante pehle niklein — gate aam taur par exam se 30 minute pehle band ho jata hai, late entry
            nahi milti.
          </li>
          <li>
            Ho sake to exam se ek din pehle centre jaakar rasta aur time dekh aayein — ya counter ko call karke route
            confirm kar lein.
          </li>
        </ul>
        <p className="mt-2 text-xs text-slate-400">
          Ye aam salah hai, har exam ka apna rule ho sakta hai — apne admit card par diya reporting time zaroor
          dekhein.
        </p>
      </div>

      {loading && <p role="status" className="text-sm text-slate-500">Counter list load ho rahi hai...</p>}
      {error && (
        <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-medium text-amber-900">
          {error}
        </p>
      )}

      {!loading && !error && (
        <>
          <label className="block max-w-xl text-sm font-semibold">
            Step 1 — City chunein
            <select
              className="mt-2 min-h-12 w-full rounded-lg border bg-white px-3 text-base"
              value={city}
              onChange={(e) => pickCity(e.target.value)}
            >
              <option value="">City chunein</option>
              {cities.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>

          {!city && (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="font-bold">Pehle apna city chunein.</p>
              <p className="mt-1 text-sm leading-6 text-slate-500">
                Sirf wahi cities dikh rahi hain jahan SafeTag counter hai. Aapke city mein counter nahi hai to apna
                venue register karke pilot se jud sakte hain.
              </p>
              <Button asChild className="mt-4">
                <Link href="/register">Register your venue</Link>
              </Button>
            </div>
          )}

          {city && cityCounters.length === 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
              <p className="font-bold">Is city mein abhi koi SafeTag counter nahi hai — apna venue register karein.</p>
              <p className="mt-1 text-sm leading-6 text-slate-500">
                Is city ke liye abhi koi reviewed counter list nahi hai. Counter judte hi yahan dikhne lagega.
              </p>
              <Button asChild className="mt-4">
                <Link href="/register">Register your venue</Link>
              </Button>
            </div>
          )}

          {city && cityCounters.length > 0 && isDirectoryCity && (
            <>
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                <p className="font-bold">Step 2 — Apna exam centre chunein</p>
                <p className="mt-1 text-sm leading-6 text-slate-500">
                  Ye Prayagraj ke exam centres ki directory hai — ye centres hain, SafeTag counters nahi. Centre
                  chunein, aur jo counter use serve karta hai wo neeche dikhega.
                </p>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <label className="block text-sm font-semibold">
                    Area chunein
                    <select
                      className="mt-2 min-h-12 w-full rounded-lg border bg-white px-3 text-base"
                      value={area}
                      onChange={(e) => setArea(e.target.value)}
                    >
                      <option value="">Sabhi areas</option>
                      {PRAYAGRAJ_AREAS.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm font-semibold">
                    Centre / college dhoondhein
                    <Input
                      className="mt-2"
                      value={centreSearch}
                      onChange={(e) => setCentreSearch(e.target.value)}
                      placeholder="e.g. MNNIT, ION, CMP..."
                    />
                  </label>
                </div>

                {centresByArea.length === 0 && (
                  <p className="mt-4 text-sm text-slate-500">
                    Is naam/area ka koi centre directory mein nahi hai. Search badal kar dekhein.
                  </p>
                )}

                <div className="mt-5 space-y-5">
                  {centresByArea.map(([areaName, list]) => (
                    <div key={areaName}>
                      <p className="text-xs font-bold uppercase tracking-widest text-[#002858]">{areaName}</p>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        {list.map((c) => (
                          <button
                            key={c.name}
                            type="button"
                            onClick={() => {
                              setSelectedCentre(c);
                              setShowAllCityCounters(false);
                            }}
                            className={`flex items-start gap-3 rounded-xl border p-3 text-left transition hover:border-[#002858]/40 hover:shadow-sm ${
                              selectedCentre?.name === c.name
                                ? "border-[#002858] bg-[#002858]/5 ring-1 ring-[#002858]"
                                : "bg-white"
                            }`}
                          >
                            <GraduationCap className="mt-0.5 size-5 shrink-0 text-[#002858]" />
                            <span>
                              <span className="block text-sm font-bold leading-5">{c.name}</span>
                              <span className="mt-1 block text-xs text-slate-500">
                                {c.area} · {CENTRE_TYPE_LABEL[c.type]}
                              </span>
                              {c.confusionNote && (
                                <span className="mt-2 block rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs leading-5 text-amber-900">
                                  <span className="font-bold">Dhyaan dein — </span>
                                  isi naam ka ek aur centre paas mein hai. {c.confusionNote} Call par counter se
                                  confirm karein ki yahi wala hai.
                                </span>
                              )}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {selectedCentre && matchedCounters.length > 0 && (
                <>
                  <p className="font-bold">
                    {selectedCentre.name} ke paas counters — call karke rasta aur kiraya poochhein:
                  </p>
                  {selectedCentre.confusionNote && (
                    <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm leading-6 text-amber-900">
                      <span className="font-bold">Dhyaan dein — </span>
                      isi naam ka ek aur centre paas mein hai. {selectedCentre.confusionNote} Call par counter se
                      confirm karein ki yahi wala hai.
                    </p>
                  )}
                  <div className="grid gap-4 md:grid-cols-2">
                    {matchedCounters.map((c) => (
                      <CounterCard key={c.id} c={c} centreName={selectedCentre.name} />
                    ))}
                  </div>
                </>
              )}

              {selectedCentre && matchedCounters.length === 0 && (
                <>
                  <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6 shadow-sm">
                    <p className="font-bold text-amber-900">
                      Is centre ke paas abhi koi SafeTag counter nahi hai.
                    </p>
                    <p className="mt-1 text-sm leading-6 text-amber-900">
                      {selectedCentre.name} ko serve karne wala koi reviewed counter abhi list nahi hai. Neeche
                      Prayagraj ke saare counters hain — unhe call karke apne centre tak ka rasta pooch lein.
                    </p>
                    <Button asChild className="mt-4">
                      <Link href="/register">Register your venue</Link>
                    </Button>
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    {cityCounters.map((c) => (
                      <CounterCard key={c.id} c={c} centreName={selectedCentre.name} />
                    ))}
                  </div>
                </>
              )}

              {!selectedCentre && (
                <button
                  type="button"
                  onClick={() => setShowAllCityCounters((v) => !v)}
                  className="font-bold text-[#002858] underline"
                >
                  {showAllCityCounters
                    ? "Counter list chhupayein ↑"
                    : "Bina centre chune, Prayagraj ke saare counters dikhayein →"}
                </button>
              )}
              {!selectedCentre && showAllCityCounters && (
                <div className="grid gap-4 md:grid-cols-2">
                  {cityCounters.map((c) => (
                    <CounterCard key={c.id} c={c} />
                  ))}
                </div>
              )}
            </>
          )}

          {city && cityCounters.length > 0 && !isDirectoryCity && (
            <>
              <label className="block max-w-xl text-sm font-semibold">
                Step 2 — Exam centre / college ka naam likhein
                <Input
                  className="mt-2"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="e.g. apne centre ya college ka naam"
                />
              </label>

              {noMatchFallback && (
                <div className="rounded-2xl border border-amber-300 bg-amber-50 p-6 shadow-sm">
                  <p className="font-bold text-amber-900">
                    Is centre ke paas abhi koi counter list nahi hai — city ke saare counters dikha rahe hain.
                  </p>
                  <p className="mt-1 text-sm leading-6 text-amber-900">
                    Neeche wale counters ko call karke pooch lein — wo aapke centre tak ka rasta bata denge.
                  </p>
                </div>
              )}

              {(noMatchFallback ? cityCounters : counters).length > 0 && (
                <div className="grid gap-4 md:grid-cols-2">
                  {(noMatchFallback ? cityCounters : counters).map((c) => (
                    <CounterCard key={c.id} c={c} centreName={q.trim() || undefined} />
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
