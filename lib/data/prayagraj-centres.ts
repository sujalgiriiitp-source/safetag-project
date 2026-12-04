/**
 * Prayagraj exam-centre directory.
 *
 * This is a DIRECTORY of real exam centres / colleges — NOT a list of
 * SafeTag counters. Every entry was verified against a real web source
 * (official college/university site, exam-centre list or directory
 * listing) on 4 Dec 2026. Never add a centre here without a source.
 * Counters are a separate thing: they come from the live database via
 * GET /api/public/counters and are matched to a centre by the counter's
 * nearbyCentres field, or by the same area/city.
 */

export type CentreType = "university" | "college" | "ion-centre" | "school";

export type PrayagrajCentre = {
  name: string;
  area: string;
  type: CentreType;
  /** Which site verified this name + area. */
  source: string;
  /**
   * Optional — ONLY where verified from a source: a same/similar-name
   * centre nearby that students confuse with this one. Never invent one.
   */
  confusionNote?: string;
};

export const PRAYAGRAJ_CENTRES: PrayagrajCentre[] = [
  {
    name: "iON Digital Zone iDZ Sallahpur",
    area: "Sallahpur",
    type: "ion-centre",
    source: "Indian Railways exam-centre annexure; IARCS ZIO centre list",
  },
  {
    name: "iON Digital Zone iDZ Sarai Inayat",
    area: "Sarai Inayat",
    type: "ion-centre",
    source: "Indian Railways exam-centre annexure",
  },
  {
    name: "University of Allahabad",
    area: "Old Katra",
    type: "university",
    source: "allduniv.ac.in (official)",
  },
  {
    name: "Motilal Nehru National Institute of Technology (MNNIT) Allahabad",
    area: "Teliyarganj",
    type: "university",
    source: "mnnit.ac.in (official)",
  },
  {
    name: "Indian Institute of Information Technology (IIIT) Allahabad",
    area: "Jhalwa",
    type: "university",
    source: "iiita.ac.in (official)",
  },
  {
    name: "CMP Degree College (Chaudhary Mahadeo Prasad Degree College)",
    area: "George Town",
    type: "college",
    source: "cmpcollege.ac.in (official)",
  },
  {
    name: "Ewing Christian College",
    area: "Mutthiganj",
    type: "college",
    source: "ecc.ac.in (official)",
  },
  {
    name: "Allahabad Degree College",
    area: "Kydganj",
    type: "college",
    source: "collegebatch.com; Shiksha",
  },
  {
    name: "SHUATS (Sam Higginbottom University of Agriculture, Technology and Sciences)",
    area: "Naini",
    type: "university",
    source: "shuats.edu.in (official)",
  },
  {
    name: "Chetna Inter College",
    area: "Kareli",
    type: "school",
    source: "in.worldorgs.com; UP Board centre allotment lists",
    confusionNote:
      "Chetna Girls Inter College bhi Kareli mein hai — dono ke beech lagbhag 1 km hai. Apne admit card par centre ka naam aur code dhyaan se dekhein.",
  },
  {
    name: "Ishwar Saran Degree College",
    area: "Teliyarganj",
    type: "college",
    source: "isdc.ac.in (official)",
  },
  {
    name: "S.S. Khanna Girls' Degree College",
    area: "Attarsuiya",
    type: "college",
    source: "sskhannagirlsdc.ac.in (official)",
  },
  {
    name: "Shambhunath Institute of Engineering & Technology (SIET)",
    area: "Jhalwa",
    type: "college",
    source: "siet.in (official)",
  },
  {
    name: "Jagat Taran Girls Degree College",
    area: "George Town",
    type: "college",
    source: "jtgdc.ac.in (official)",
    confusionNote:
      "Jagat Taran Girls Inter College bhi George Town mein hai (Malviya Road) — Degree College se alag centre hai.",
  },
  {
    name: "Arya Kanya Degree College",
    area: "Mutthiganj",
    type: "college",
    source: "akpgc.in (official)",
    confusionNote:
      "Arya Kanya Inter College bhi Mutthiganj area mein hai — Degree College se alag centre hai.",
  },
  {
    name: "United Institute of Technology",
    area: "Naini",
    type: "college",
    source: "united.ac.in (official)",
  },
  {
    name: "Institute of Engineering and Rural Technology (IERT)",
    area: "Chatham Lines",
    type: "college",
    source: "iert.ac.in (official); IERT entrance brochure",
  },
];

/** Distinct areas, in the order they first appear in the directory. */
export const PRAYAGRAJ_AREAS: string[] = Array.from(
  new Set(PRAYAGRAJ_CENTRES.map((c) => c.area))
);

export const CENTRE_TYPE_LABEL: Record<CentreType, string> = {
  university: "University",
  college: "College",
  "ion-centre": "iON Digital Zone (exam centre)",
  school: "Inter College",
};
