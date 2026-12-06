"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Camera, Package, RefreshCw, ScanLine } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { readApiJson } from "@/lib/api";
import { downscaleImage, ocrIdCard } from "@/lib/id-ocr";
import { Navbar } from "@/components/shared/navbar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CustodyItem, IdType, VenueOperations } from "@/types/pilot";
import { ID_TYPE_LABELS } from "@/types/pilot";
import type { VenueType } from "@/types";
import type { custodyView } from "@/lib/pilot/custody";

const Scanner = dynamic(() => import("@yudiel/react-qr-scanner").then((mod) => mod.Scanner), { ssr: false });
type RecordView = ReturnType<typeof custodyView>;
type Workspace = {
  actor: { name: string; role: string; operatorId: string; actingAsVenue?: boolean }; venue: { name: string; city: string; type: VenueType };
  operations: VenueOperations | null; occupied: string[]; records: RecordView[]; page: number; total: number;
  staff: { _id: string; name: string; phone: string; email?: string; role: string; isActive: boolean }[];
  stats: { _id: string; count: number; collectedPaise: number }[]; overdueCount: number; integrations: Record<string, string | boolean>;
};
const newItem = (): CustodyItem => ({ name: "Mobile Phone", quantity: 1, condition: "No visible damage", notes: "" });

// In-progress check-in draft: the Android camera app takes the foreground
// when the operator photographs an item, and the browser tab can reload on
// return — wiping every useState below. The draft survives that reload, so
// the operator resumes where they left off instead of starting over.
// Only the masked ID (last 4) + hash are ever kept — never the full ID
// number, never the card photo.
const DRAFT_KEY = "safetag-checkin-draft-v1";
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
type CheckinForm = { visitorName: string; visitorPhone: string; visitorEmail: string; guardianPhone: string; guardianEmail: string; visitorConsent: boolean; guardianConsent: boolean };
type CheckinIdScan = { idType: IdType | ""; idHolderName: string; idMasked: string; idHash: string; idConsent: boolean };
type CheckinDraft = { step: number; form: CheckinForm; items: CustodyItem[]; idScan: CheckinIdScan; stepPhoto: string; venueName: string; savedAt: number };
const DEFAULT_FORM: CheckinForm = { visitorName: "", visitorPhone: "", visitorEmail: "", guardianPhone: "", guardianEmail: "", visitorConsent: false, guardianConsent: false };
const DEFAULT_ID_SCAN: CheckinIdScan = { idType: "", idHolderName: "", idMasked: "", idHash: "", idConsent: false };
const ID_TYPES: (IdType | "")[] = ["", "aadhaar", "pan", "admit", "icard", "other"];
function sanitizeForm(value: unknown): CheckinForm {
  const v = (value ?? {}) as Record<string, unknown>;
  return {
    visitorName: typeof v.visitorName === "string" ? v.visitorName : "",
    visitorPhone: typeof v.visitorPhone === "string" ? v.visitorPhone : "",
    visitorEmail: typeof v.visitorEmail === "string" ? v.visitorEmail : "",
    guardianPhone: typeof v.guardianPhone === "string" ? v.guardianPhone : "",
    guardianEmail: typeof v.guardianEmail === "string" ? v.guardianEmail : "",
    visitorConsent: v.visitorConsent === true,
    guardianConsent: v.guardianConsent === true,
  };
}
function sanitizeItems(value: unknown): CustodyItem[] {
  if (!Array.isArray(value) || value.length === 0) return [newItem()];
  return value.slice(0, 20).map((raw) => {
    const v = (raw ?? {}) as Record<string, unknown>;
    const quantity = typeof v.quantity === "number" && Number.isFinite(v.quantity) ? Math.min(20, Math.max(1, Math.round(v.quantity))) : 1;
    return {
      name: typeof v.name === "string" && v.name ? v.name : "Mobile Phone",
      quantity,
      condition: typeof v.condition === "string" ? v.condition : "No visible damage",
      notes: typeof v.notes === "string" ? v.notes : "",
    };
  });
}
function sanitizeIdScan(value: unknown): CheckinIdScan {
  const v = (value ?? {}) as Record<string, unknown>;
  return {
    idType: ID_TYPES.includes(v.idType as IdType | "") ? (v.idType as IdType | "") : "",
    idHolderName: typeof v.idHolderName === "string" ? v.idHolderName : "",
    idMasked: typeof v.idMasked === "string" ? v.idMasked : "",
    idHash: typeof v.idHash === "string" ? v.idHash : "",
    idConsent: v.idConsent === true,
  };
}
function readDraft(): CheckinDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CheckinDraft>;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > DRAFT_TTL_MS) return null;
    if (typeof parsed.step !== "number" || parsed.step < 1 || parsed.step > 5) return null;
    return {
      step: parsed.step,
      form: sanitizeForm(parsed.form),
      items: sanitizeItems(parsed.items),
      idScan: sanitizeIdScan(parsed.idScan),
      stepPhoto: typeof parsed.stepPhoto === "string" ? parsed.stepPhoto : "",
      venueName: typeof parsed.venueName === "string" ? parsed.venueName : "",
      savedAt: parsed.savedAt,
    };
  } catch { return null; }
}
function clearDraft(): void {
  try { localStorage.removeItem(DRAFT_KEY); } catch { /* storage unavailable — the draft simply won't persist */ }
}

// In-page camera capture: on low-memory Android phones the native camera app
// kills the background browser tab ("Unable to complete previous operation
// due to low memory"), so the photo never comes back and the page reloads.
// This captures inside the page with getUserMedia — the browser never leaves
// the foreground, so there is no reload and no memory kill. The captured
// frame (max 1600px, JPEG ~0.85) is handed to onCapture as a data URL; the
// caller feeds it into the existing flow. Gallery stays as a fallback.
function InPageCamera({ onCapture, disabled }: { onCapture: (dataUrl: string) => void; disabled?: boolean }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [open, setOpen] = useState(false);
  const [cameraError, setCameraError] = useState("");

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setOpen(false);
  }, []);

  // Release the camera when this box unmounts (step change / record select).
  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (open && video && streamRef.current) {
      video.srcObject = streamRef.current;
      void video.play().catch(() => { /* autoplay blocked — the preview still shows on tap */ });
    }
  }, [open]);

  async function startCamera() {
    setCameraError("");
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError("Camera ki permission dein ya gallery se photo chunein");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      streamRef.current = stream;
      setOpen(true);
    } catch {
      setCameraError("Camera ki permission dein ya gallery se photo chunein");
    }
  }

  function capturePhoto() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    stopCamera();
    onCapture(dataUrl);
  }

  return <>
    {!open && <Button type="button" variant="outline" disabled={disabled} onClick={() => void startCamera()}><Camera className="size-4" />Camera se photo lein</Button>}
    {cameraError && <p className="mt-2 text-sm text-red-700">{cameraError}</p>}
    {open && <div className="mt-2 space-y-2">
      <video ref={videoRef} playsInline muted autoPlay className="max-h-64 w-full rounded-xl bg-black object-contain" />
      <div className="flex gap-2">
        <Button type="button" onClick={capturePhoto}>Photo lo</Button>
        <Button type="button" variant="outline" onClick={stopCamera}>Band karein</Button>
      </div>
    </div>}
  </>;
}
const money = (amount: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(amount / 100);
const date = (value: unknown) => new Date(String(value)).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
function subscribeOnline(update: () => void) {
  window.addEventListener("online", update); window.addEventListener("offline", update);
  return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
}
const onlineSnapshot = () => navigator.onLine;
const serverOnlineSnapshot = () => true;

export function PilotWorkspace() {
  const router = useRouter();
  const [data, setData] = useState<Workspace | null>(null);
  const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const online = useSyncExternalStore(subscribeOnline, onlineSnapshot, serverOnlineSnapshot);
  const [now, setNow] = useState(0);
  const [search, setSearch] = useState(""); const [filter, setFilter] = useState(""); const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<RecordView | null>(null);
  const [receipt, setReceipt] = useState<{ receiptPath: string; collectionCode: string } | null>(null);
  const [emailStatus, setEmailStatus] = useState<{ sentTo: string[]; failed: string[] } | null>(null);
  const [returnEmailStatus, setReturnEmailStatus] = useState<{ sentTo: string[]; failed: string[] } | null>(null);
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID()); const [returnKey, setReturnKey] = useState(() => crypto.randomUUID());
  // Restore the in-progress check-in after a camera-return reload (see DRAFT_KEY above).
  const [initialDraft] = useState<CheckinDraft | null>(() => readDraft());
  const [form, setForm] = useState<CheckinForm>(() => initialDraft?.form ?? DEFAULT_FORM);
  const [items, setItems] = useState<CustodyItem[]>(() => initialDraft?.items ?? [newItem()]);
  const [photoAsset, setPhotoAsset] = useState(""); const [location, setLocation] = useState("");
  const [step, setStep] = useState(() => initialDraft?.step ?? 1);
  const [stepPhoto, setStepPhoto] = useState(() => initialDraft?.stepPhoto ?? "");
  const [stepPhotoPreview, setStepPhotoPreview] = useState(() => initialDraft?.stepPhoto ?? "");
  const [aiSuggestions, setAiSuggestions] = useState<string[]>([]);
  const [aiState, setAiState] = useState<"idle" | "checking" | "done" | "unavailable">("idle");
  const [collectionCode, setCollectionCode] = useState(""); const [verified, setVerified] = useState(false);
  // ID-card scan for slip-free return: scanned once at check-in, matched at return.
  // Only the masked number (last 4) + a hash are stored — never the full number, never the card photo.
  const [idScan, setIdScan] = useState<CheckinIdScan>(() => initialDraft?.idScan ?? DEFAULT_ID_SCAN);
  const [idScanState, setIdScanState] = useState<"idle" | "checking" | "done" | "unavailable">("idle");
  const [idVerifyToken, setIdVerifyToken] = useState("");
  const [idVerifyState, setIdVerifyState] = useState<"idle" | "checking" | "done">("idle");
  const [idVerifyResult, setIdVerifyResult] = useState<{ matched: boolean; reason: string; matchedName: string } | null>(null);
  const [scanning, setScanning] = useState(false); const [reason, setReason] = useState(""); const [verification, setVerification] = useState("");
  // Inline confirms replace window.confirm(): the native dialog is jarring
  // on mobile and gives the operator no context. One action at a time.
  const [confirmAction, setConfirmAction] = useState<"another" | "cash" | "return" | null>(null);
  // Mobile tabs: check-in and storage/return sit side by side on desktop,
  // but on a phone they are two tabs so the operator never scrolls past a
  // long form to reach the return panel.
  const [mobileTab, setMobileTab] = useState<"checkin" | "return">("checkin");
  const [printer, setPrinter] = useState<"58mm" | "80mm">("80mm");
  const [config, setConfig] = useState({ hours: "08:00 - 20:00", locations: "A-01\nA-02", acceptedItems: "Mobile Phone\nWallet\nBag", prohibitedItems: "Weapons\nHazardous materials", feePaise: 0, pricingTerms: "Flat fee per deposit; ask staff about closing time.", retentionDays: 30, nearbyCentres: "", travelNote: "" });
  const [invite, setInvite] = useState({ name: "", phone: "", email: "", role: "operator" }); const [inviteToken, setInviteToken] = useState("");

  const load = useCallback(async () => {
    const res = await fetch(`/api/pilot/workspace?page=${page}&state=${encodeURIComponent(filter)}&q=${encodeURIComponent(search)}`, { cache: "no-store" });
    const next = await readApiJson<Workspace>(res, "Workspace could not load"); setData(next);
  }, [filter, page, search]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/pilot/workspace?page=${page}&state=${encodeURIComponent(filter)}&q=${encodeURIComponent(search)}`, { cache: "no-store", signal: controller.signal })
      .then((res) => readApiJson<Workspace>(res, "Workspace could not load"))
      .then((next) => { if (!controller.signal.aborted) { setData(next); setNow(Date.now()); setError(""); } })
      .catch((e) => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [page, filter, search]);
  // Never show one venue's draft on another venue's counter.
  useEffect(() => {
    const venueName = data?.venue.name;
    if (!venueName) return;
    const draft = readDraft();
    if (draft && draft.venueName && draft.venueName !== venueName) {
      clearDraft();
      setForm(DEFAULT_FORM); setItems([newItem()]); setStep(1); setStepPhoto(""); setStepPhotoPreview(""); setAiSuggestions([]); setAiState("idle");
      setIdScan(DEFAULT_ID_SCAN); setIdScanState("idle");
    }
  }, [data?.venue.name]);
  // Save the in-progress check-in on every change, so a camera-return tab
  // reload resumes it. Skipped while a record is open (nothing in progress),
  // and an untouched step-1 form removes the key instead of saving it.
  useEffect(() => {
    if (selected) return;
    try {
      const untouched = step === 1 && !stepPhoto && !idScan.idHolderName && !idScan.idMasked && !idScan.idHash
        && !form.visitorName && !form.visitorPhone && !form.visitorEmail && !form.guardianPhone && !form.guardianEmail;
      if (untouched) { localStorage.removeItem(DRAFT_KEY); return; }
      const draft: CheckinDraft = { step, form, items, idScan, stepPhoto, venueName: data?.venue.name ?? "", savedAt: Date.now() };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch { /* storage full or unavailable — the check-in still works, it just won't survive a reload */ }
  }, [step, form, items, idScan, stepPhoto, data?.venue.name, selected]);

  async function run(work: () => Promise<void>) {
    if (!online) { setError("Internet required. Action not submitted / Offline mein record confirm nahi hua."); return; }
    setBusy(true); setError(""); setNotice("");
    try { await work(); await load(); } catch (e) { setError(e instanceof Error ? e.message : "Action failed. Retry with the same request."); } finally { setBusy(false); }
  }
  async function send<T>(url: string, body: unknown): Promise<T> {
    return readApiJson<T>(await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), "Request failed");
  }
  async function action(body: unknown) {
    if (!selected) return;
    const result = await send<{ record: RecordView; collectionCode?: string; email?: { sentTo: string[]; failed: string[] } }>(`/api/pilot/deposits/${selected.id}`, body);
    setSelected(result.record);
    if (result.record.state !== selected.state) setVerified(false);
    // Return emails come back on the return action only — show them with
    // return wording, distinct from the deposit email line.
    if ((body as { action?: string })?.action === "return" && result.email) setReturnEmailStatus(result.email);
    // A successful return consumes the single-use ID token — clear it so it can never be reused.
    if ((body as { action?: string })?.action === "return") { setIdVerifyToken(""); setIdVerifyResult(null); setIdVerifyState("idle"); }
    if (result.collectionCode) { setReceipt((current) => current ? { ...current, collectionCode: result.collectionCode! } : { receiptPath: "", collectionCode: result.collectionCode! }); setNotice("Old collection coupon invalidated. Give the new coupon only to the verified visitor."); }
    else setNotice("Server confirmed / Record save ho gaya");
  }
  async function checkin(event: FormEvent) {
    event.preventDefault();
    // Enter key on an early step moves forward instead of registering.
    if (step !== 5) {
      // Same gate as the Next button: Step 4 needs the one photo before moving on.
      if (step === 4 && !stepPhoto) { setError("Saman ki photo lena zaroori hai — ek baar photo lein, yehi photo check-in, store aur receipt sab ke liye use hogi."); return; }
      setStep((s) => Math.min(5, s + 1)); return;
    }
    await run(async () => {
      const result = await send<{ record: RecordView; receiptPath: string; collectionCode: string; replayed?: boolean; email?: { sentTo: string[]; failed: string[] } }>("/api/pilot/deposits", { ...form, items, requestKey, ...(hasId ? { idType: idScan.idType || "other", idHolderName: idScan.idHolderName, idMasked: idScan.idMasked, idHash: idScan.idHash, idConsent: idScan.idConsent } : {}) });
      setSelected(result.record); setReceipt(result); setPhotoAsset(""); setLocation(""); setVerified(false);
      setEmailStatus(result.email ?? null); setReturnEmailStatus(null);
      // The check-in is done — the draft must not come back on the next reload.
      clearDraft();
      // The scanned ID belongs to this registration only — clear it so the next visitor never inherits it.
      setIdScan({ idType: "", idHolderName: "", idMasked: "", idHash: "", idConsent: false }); setIdScanState("idle");
      if (!result.replayed && stepPhoto) {
        // One photo for the whole flow: upload Step 4's photo now, retry once on failure.
        let savedAssetId = "";
        for (let attempt = 0; attempt < 2 && !savedAssetId; attempt++) {
          try {
            const saved = await send<{ assetId: string }>("/api/pilot/assets", { custodyId: result.record.id, imageBase64: stepPhoto });
            savedAssetId = saved.assetId;
          } catch { /* retry once, then fall through to the store-panel retry */ }
        }
        if (savedAssetId) {
          setPhotoAsset(savedAssetId);
          setNotice("REGISTERED only. Photo saved. Pick a location and tap Approve & store after physically placing the items.");
        } else {
          // Keep stepPhoto in state: the store panel re-sends this same photo, no new capture needed.
          setNotice("REGISTERED only. Photo abhi server par save nahi hui — store panel se 'Photo dobara bhejein' dabayein.");
        }
      } else setNotice("REGISTERED only. Step 4 wali photo store ke liye use hogi — location chunein aur Approve & store dabayein.");
    });
  }
  /** Re-send the Step 4 photo to the server — same photo, no new capture. */
  async function retryStepPhoto() {
    if (!selected || !stepPhoto) return;
    await run(async () => {
      const saved = await send<{ assetId: string }>("/api/pilot/assets", { custodyId: selected.id, imageBase64: stepPhoto });
      setPhotoAsset(saved.assetId);
      setNotice("Private photo saved. Inspect actual items before acceptance.");
    });
  }
  async function upload(file?: File) {
    if (!file || !selected) return;
    await run(async () => {
      if (file.size > 5 * 1024 * 1024) throw new Error("Photo must be under 5 MB");
      const imageBase64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
      const result = await send<{ assetId: string }>("/api/pilot/assets", { custodyId: selected.id, imageBase64 });
      setPhotoAsset(result.assetId); setNotice("Private photo saved. Inspect actual items before acceptance.");
    });
  }
  /** Same upload as upload(), but from an in-page camera capture (data URL) — no native camera app, no tab reload. */
  async function uploadDataUrl(dataUrl: string) {
    if (!selected) return;
    await run(async () => {
      const result = await send<{ assetId: string }>("/api/pilot/assets", { custodyId: selected.id, imageBase64: dataUrl });
      setPhotoAsset(result.assetId); setNotice("Private photo saved. Inspect actual items before acceptance.");
    });
  }
  /** Step 4 photo: downscale first (a full-res phone photo is often >5MB,
   * and its ~8–16MB base64 string is what pressures the tab into reloading
   * when the camera returns), keep the small image locally, then ask the
   * existing AI detector for category suggestions. Suggestions only — never approval. */
  async function detectPhoto(file: File) {
    const imageBase64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
    await processItemPhoto(imageBase64, file.name);
  }
  /** Same logic as detectPhoto, but from an in-page camera capture (data URL) instead of a file. */
  async function processItemPhoto(imageBase64: string, fileName: string) {
    // Same canvas downscale as the ID scan (max 1600px, JPEG ~0.85). If it
    // fails, keep the original — the size guard below still applies.
    let small = imageBase64;
    try { small = await downscaleImage(imageBase64); } catch { /* keep original */ }
    const approxBytes = Math.floor(((small.split(",")[1]?.length ?? 0) * 3) / 4);
    if (approxBytes > 5 * 1024 * 1024) { setError("Photo must be under 5 MB"); return; }
    setStepPhoto(small); setStepPhotoPreview(small); setAiState("checking"); setAiSuggestions([]); setError("");
    try {
      const detected = await readApiJson<{ detectedItems?: string[]; source?: string; warning?: string }>(await fetch("/api/ai/detect-items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imageBase64: small, fileName, venueType: data?.venue.type || "exam" }) }), "Could not detect items");
      setAiSuggestions(detected.detectedItems ?? []);
      setAiState(detected.source === "google-vision" || detected.source === "demo-filename" || detected.source === "filename" ? "done" : "unavailable");
    } catch { setAiState("unavailable"); setAiSuggestions([]); }
  }
  /** ID-card scan at check-in: on-device OCR (Tesseract.js) fills the name + ID fields; the operator reviews and corrects. The card photo is OCRed in the browser and never uploaded. */
  async function scanIdCard(file: File) {
    if (file.size > 5 * 1024 * 1024) { setError("Photo must be under 5 MB"); return; }
    const imageBase64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
    await processIdScan(imageBase64);
  }
  /** Same logic as scanIdCard, but from an in-page camera capture (data URL) instead of a file. */
  async function processIdScan(imageBase64: string) {
    setIdScanState("checking"); setError("");
    try {
      const result = await ocrIdCard(imageBase64);
      if (!result.name && !result.masked && !result.idHash) { setIdScanState("done"); setError("ID card saaf nahi padha — naam aur number manually bharein."); return; }
      setIdScan({ idType: (result.idType || "other") as IdType, idHolderName: result.name || "", idMasked: result.masked || "", idHash: result.idHash || "", idConsent: false });
      if (result.name) setForm((f) => ({ ...f, visitorName: result.name || f.visitorName }));
      setIdScanState("done");
    } catch { setIdScanState("unavailable"); setError("ID scan nahi ho saka — details manually bharein."); }
  }
  /** ID-card verify at return: the card is OCRed on the device and only the number hash + name are sent to the server, which matches them against the identity stored at check-in. On a match the operator confirms and Mark Returned is enabled without the coupon. */
  async function verifyIdCard(file: File) {
    if (!selected) return;
    if (file.size > 5 * 1024 * 1024) { setError("Photo must be under 5 MB"); return; }
    const imageBase64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file); });
    await processIdVerify(imageBase64);
  }
  /** Same logic as verifyIdCard, but from an in-page camera capture (data URL) instead of a file. */
  async function processIdVerify(imageBase64: string) {
    if (!selected) return;
    setIdVerifyState("checking"); setError("");
    try {
      const scanned = await ocrIdCard(imageBase64);
      if (!scanned.name && !scanned.masked && !scanned.idHash) {
        setIdVerifyResult({ matched: false, reason: "unreadable", matchedName: "" });
        setIdVerifyState("done");
        return;
      }
      const result = await send<{ matched: boolean; reason: string; matchedName: string; masked?: string; idVerifyToken?: string }>(`/api/pilot/deposits/${selected.id}`, { action: "verify-id", idHash: scanned.idHash, name: scanned.name, masked: scanned.masked });
      setIdVerifyResult({ matched: result.matched, reason: result.reason, matchedName: result.matchedName });
      if (result.matched && result.idVerifyToken) { setIdVerifyToken(result.idVerifyToken); setVerified(true); }
      setIdVerifyState("done");
    } catch (e) { setIdVerifyState("done"); setError(e instanceof Error ? e.message : "ID verify nahi ho saka — coupon se try karein"); }
  }
  async function selectRecord(record: RecordView) {
    setMobileTab("return");
    setSelected(record); setReceipt(null); setEmailStatus(null); setReturnEmailStatus(null); setPhotoAsset(record.photoPath?.split("/").pop() || "");
    setIdVerifyToken(""); setIdVerifyResult(null); setIdVerifyState("idle"); setConfirmAction(null);
    // stepPhoto belongs to the in-progress check-in, not to the record picked here —
    // clear it so the store panel never re-sends the wrong visitor's photo.
    setStepPhoto(""); setStepPhotoPreview(""); setAiSuggestions([]); setAiState("idle");
    setCollectionCode(""); setVerified(false); setReturnKey(crypto.randomUUID());
    // Reprint: the GET returns the CURRENT collection code for a STORED record —
    // use it, so the print button + slip render without rotating the coupon.
    const res = await readApiJson<{ receiptPath: string; collectionCode?: string }>(await fetch(`/api/pilot/deposits/${record.id}`), "Receipt unavailable");
    setReceipt({ receiptPath: res.receiptPath, collectionCode: res.collectionCode ?? "" });
  }
  function scan(value: string) {
    const match = value.match(/^STC:([a-f0-9-]{36}):([A-Za-z0-9_-]{43})$/i);
    if (!match) { setError("Scan the separate collection coupon, not the public receipt QR"); setScanning(false); return; }
    setConfirmAction(null); setMobileTab("return");
    run(async () => {
      const found = await readApiJson<{ record: RecordView; receiptPath: string; collectionCode?: string }>(await fetch(`/api/pilot/deposits/${match[1]}`), "Deposit not found for this venue");
      setSelected(found.record); setReceipt({ receiptPath: found.receiptPath, collectionCode: found.collectionCode ?? "" }); setCollectionCode(match[2]); setVerified(false); setReturnKey(crypto.randomUUID());
      setIdVerifyToken(""); setIdVerifyResult(null); setIdVerifyState("idle");
      setPhotoAsset(found.record.photoPath?.split("/").pop() || "");
      // stepPhoto belongs to the in-progress check-in, not to the scanned record.
      setStepPhoto(""); setStepPhotoPreview(""); setAiSuggestions([]); setAiState("idle");
    });
    setScanning(false);
  }
  const label = "grid gap-1.5 text-sm font-semibold text-slate-700";
  const card = "rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6";
  const stateChip: Record<string, string> = { REGISTERED: "bg-amber-100 text-amber-900", STORED: "bg-blue-100 text-blue-900", RETURNED: "bg-emerald-100 text-emerald-900", CANCELLED: "bg-slate-200 text-slate-700" };
  const stateBorder: Record<string, string> = { REGISTERED: "border-l-amber-500", STORED: "border-l-blue-700", RETURNED: "border-l-emerald-500", CANCELLED: "border-l-slate-400" };
  const manager = data?.actor.role === "admin";
  // Notification retry only helps jobs that actually failed or were never
  // configured — "pending" jobs are already queued and retry themselves.
  const pendingNotifications = selected?.notifications.filter((n) => n.state === "pending").length ?? 0;
  const failedNotifications = selected?.notifications.filter((n) => n.state === "failed" || n.state === "not_configured").length ?? 0;
  const step1Ok = form.visitorName.trim().length >= 2 && form.visitorPhone.trim().length >= 10;
  const hasId = Boolean(idScan.idHolderName || idScan.idMasked || idScan.idHash);
  const emailOk = (value: string) => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  const visitorEmailOk = emailOk(form.visitorEmail);
  const guardianEmailOk = emailOk(form.guardianEmail);
  const step3Ok = items.length >= 1 && items.every((i) => i.name.trim() && i.condition.trim());
  const stepGate = (from: number) => from === 1 ? step1Ok && visitorEmailOk && (!hasId || idScan.idConsent) : from === 2 ? guardianEmailOk : from === 3 ? step3Ok : from === 4 ? Boolean(stepPhoto) : true;
  const canGoToStep = (target: number) => target <= step || (target === step + 1 && stepGate(step));
  const locationsReady = Boolean(data?.operations?.locations.length);
  const staleCount = data?.stats.find((entry) => entry._id === "REGISTERED")?.count ?? 0;
  const setupIncomplete = manager && (!locationsReady || !(data?.operations?.nearbyCentres?.length) || !data?.operations?.travelNote);
  const acceptedItems = data?.operations?.acceptedItems || [];
  const itemOptions = (current: string) => acceptedItems.includes(current) ? acceptedItems : [current, ...acceptedItems];
  const aiMatched = aiSuggestions.filter((s) => items.some((i) => i.name.toLowerCase() === s.toLowerCase()));

  return <div className="min-h-screen bg-slate-50 text-slate-900">
    <div className="pilot-no-print"><Navbar /></div>
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <div className="pilot-no-print space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div><p className="text-xs font-bold uppercase tracking-widest text-cyan-700">SafeTag · Controlled pilot</p><h1 className="mt-2 text-3xl font-bold">{data?.venue.name || "Counter workspace"}</h1><p className="mt-2 text-sm text-slate-600">{data?.actor.name} · {data?.actor.role} · Online confirmation required</p></div>
          <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => run(load)}><RefreshCw className="size-4" />Refresh</Button><Button variant="outline" onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.replace("/login"); router.refresh(); }}>Logout</Button>{manager && <Button asChild variant="outline"><Link href="#venue-setup">Venue setup</Link></Button>}<Button asChild variant="outline"><Link href="/pilot#records">All records</Link></Button></div>
        </header>
        <p role="status" className={`rounded-xl border px-4 py-3 text-sm font-semibold ${online ? "border-cyan-200 bg-cyan-50 text-cyan-900" : "border-red-300 bg-red-50 text-red-900"}`}>{online ? "Online / Internet connected" : "OFFLINE: no check-in or return is confirmed. Follow numbered paper outage procedure."}</p>
        {data?.actor.actingAsVenue && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-900"><span>You are working here as the platform admin, acting as operator for {data.venue.name}. Everything you do is recorded under the admin account.</span><Button variant="outline" onClick={async () => { await fetch("/api/pilot/platform/act-as", { method: "DELETE" }); router.replace("/pilot/platform"); router.refresh(); }}>Back to admin</Button></div>}
        {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-900"><p>{error}</p>{/not approved yet|was (suspended|rejected)|revoked|no longer exists/i.test(error) && <p className="mt-2 text-sm">Your login worked — this is about your venue, not your code. If your venue was just registered, wait for the SafeTag admin to approve it. If you think you are attached to the wrong venue, write to <a className="font-bold underline" href="mailto:teamsafetag@gmail.com">teamsafetag@gmail.com</a> with your login email and venue name.</p>}<button className="ml-3 mt-2 underline" onClick={() => run(load)}>Retry</button></div>}
        {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">{notice}</p>}
        {emailStatus && selected && (emailStatus.sentTo.length > 0 || emailStatus.failed.length > 0) && <p role="status" className={`rounded-xl border p-4 ${emailStatus.failed.length === 0 ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}>{emailStatus.sentTo.length > 0 && <>Deposit email bhej diya gaya: {emailStatus.sentTo.join(", ")}.</>}{emailStatus.failed.length > 0 && <> Email nahi bheja ja saka: {emailStatus.failed.join(", ")} — receipt / WhatsApp se details dein.</>}</p>}
        {returnEmailStatus && selected && (returnEmailStatus.sentTo.length > 0 || returnEmailStatus.failed.length > 0) && <p role="status" className={`rounded-xl border p-4 ${returnEmailStatus.failed.length === 0 ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}>{returnEmailStatus.sentTo.length > 0 && <>Return email bhej diya gaya: {returnEmailStatus.sentTo.join(", ")}.</>}{returnEmailStatus.failed.length > 0 && <> Return email nahi bheja ja saka: {returnEmailStatus.failed.join(", ")} — receipt / WhatsApp se details dein.</>}</p>}
        {data && <><section className="grid grid-cols-2 gap-3 lg:grid-cols-4">{["REGISTERED", "STORED", "RETURNED", "CANCELLED"].map((state) => <div key={state} className={`${card} border-l-4 ${stateBorder[state]}`}><p className="text-3xl font-bold text-[#002858]">{data.stats.find((entry) => entry._id === state)?.count || 0}</p><p className="mt-2"><span className={`inline-block rounded-full px-2.5 py-1 text-xs font-bold tracking-wide ${stateChip[state]}`}>{state}</span></p></div>)}</section>
          {data.overdueCount > 0 && <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm font-semibold text-red-900">⚠ {data.overdueCount} saman 3 ghante se zyada se pada hai — visitor ko call karke return yaad dilayein. <button type="button" className="underline" onClick={() => setFilter("STORED")}>Overdue wale records dekhein</button></div>}
          {staleCount > 0 && <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{staleCount} registration{staleCount > 1 ? "s" : ""} abhi store nahi hui — record kholein, photo + location dekar “Approve &amp; store” karein. Zaroorat na ho to Cancel karein. <button type="button" className="underline" onClick={() => setFilter("REGISTERED")}>Store baki wale dekhein</button></div>}
          <details className={card}><summary className="cursor-pointer font-bold">System status — Database, WhatsApp, AI</summary><div className="mt-3 grid gap-2 text-sm sm:grid-cols-2"><p>Database: connected</p><p>Photo storage: {String(data.integrations.storage)}</p><p>AI photo check: {data.integrations.ai ? "on hai" : "band hai — photo se item suggest nahi hoga, items manually chunein"}</p><p>WhatsApp notifications: {data.integrations.notifications === "not configured / disabled" ? "band hain — Twilio setup abhi nahi hua. Email se notifications ja rahi hain." : "on hain"}</p><p>Offline mode: online zaroori hai</p><p>Storage: {data.occupied.length} / {data.operations?.locations.length || 0} locations used</p><p>Open incidents: {data.records.filter((r) => r.incident).length} on this page</p><p>At shift change: count occupied bins, reconcile cash, and sign the physical handover register.</p>{data.integrations.notifications === "not configured / disabled" && <p className="sm:col-span-2">WhatsApp on karne ke liye Twilio account + message templates chahiye — ye server setting hai, yahan se on nahi hoti. SafeTag team se poochhein.</p>}</div></details>
        {manager && <details id="venue-setup" className={`${card} scroll-mt-20`}><summary className="cursor-pointer text-lg font-bold">Venue setup — Capacity, pricing, centres aur staff{setupIncomplete && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-900">Setup baki hai</span>}</summary><div className="mt-5 grid gap-6 lg:grid-cols-2"><form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); run(async () => { await send("/api/pilot/operations", { ...config, locations: config.locations.split("\n").filter(Boolean), acceptedItems: config.acceptedItems.split("\n").filter(Boolean), prohibitedItems: config.prohibitedItems.split("\n").filter(Boolean), nearbyCentres: config.nearbyCentres.split("\n").map((v) => v.trim()).filter(Boolean), travelNote: config.travelNote }); setNotice("Operations saved"); }); }}><label className={label}>Operating hours<Input value={config.hours} onChange={(e) => setConfig({ ...config, hours: e.target.value })} /></label>{(["locations", "acceptedItems", "prohibitedItems"] as const).map((key) => <label key={key} className={label}>{key} (one per line)<textarea className="min-h-20 rounded-lg border p-3 text-base" value={config[key]} onChange={(e) => setConfig({ ...config, [key]: e.target.value })} /></label>)}<label className={label}>Fee per deposit, paise (100 paise = ₹1)<Input type="number" min={0} max={100000} value={config.feePaise} onChange={(e) => setConfig({ ...config, feePaise: Number(e.target.value) })} /></label><label className={label}>Visitor pricing terms<Input value={config.pricingTerms} onChange={(e) => setConfig({ ...config, pricingTerms: e.target.value })} /></label><label className={label}>Nearby exam centres / colleges (one per line)<textarea className="min-h-20 rounded-lg border p-3 text-base" value={config.nearbyCentres} onChange={(e) => setConfig({ ...config, nearbyCentres: e.target.value })} placeholder="Ek line mein ek centre ya college ka naam" /></label><label className={label}>Travel note — aane aur wapsi ka rasta (max 300 chars)<Input maxLength={300} value={config.travelNote} onChange={(e) => setConfig({ ...config, travelNote: e.target.value })} placeholder="Station se aane ka rasta + kiraya, aur wapsi ka rasta" /></label><label className={label}>Photo retention days (1-90)<Input type="number" min={1} max={90} value={config.retentionDays} onChange={(e) => setConfig({ ...config, retentionDays: Number(e.target.value) })} /></label><Button disabled={busy}>Save capacity and pricing</Button><Button type="button" variant="outline" onClick={() => { if (data.operations) setConfig({ ...data.operations, locations: data.operations.locations.join("\n"), acceptedItems: data.operations.acceptedItems.join("\n"), prohibitedItems: data.operations.prohibitedItems.join("\n"), nearbyCentres: (data.operations.nearbyCentres || []).join("\n"), travelNote: data.operations.travelNote || "" }); }}>Load saved settings</Button></form><section className="space-y-3"><h3 className="font-bold">Staff invitations</h3><label className={label}>Staff name<Input value={invite.name} onChange={(e) => setInvite({ ...invite, name: e.target.value })} /></label><label className={label}>Staff phone<Input type="tel" value={invite.phone} onChange={(e) => setInvite({ ...invite, phone: e.target.value })} /></label><label className={label}>Staff email (login uses email)<Input type="email" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} /></label><label className={label}>Role<select className="min-h-11 rounded-lg border p-2 text-base" value={invite.role} onChange={(e) => setInvite({ ...invite, role: e.target.value })}><option value="operator">Operator</option><option value="admin">Venue manager</option></select></label><Button disabled={busy} onClick={() => run(async () => { const value = await send<{ inviteToken: string }>("/api/pilot/staff", { action: "invite", ...invite }); setInviteToken(value.inviteToken); })}>Create invitation (48h)</Button>{inviteToken && <p className="break-all rounded-lg bg-slate-50 p-3 text-sm">Share securely with this staff member. Login with OTP and invitation token: {inviteToken}</p>}{data.staff.map((member) => <div key={member._id} className="rounded-xl border p-3 text-sm"><p className="font-bold">{member.name} · {member.role} · {member.isActive ? "Active" : "Revoked"}</p><p>{member.phone}{member.email ? ` · ${member.email}` : ""}</p>{member._id !== data.actor.operatorId && <div className="mt-2 flex gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => { await send("/api/pilot/staff", { action: "revoke", operatorId: member._id }); })}>Revoke</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => { await send("/api/pilot/staff", { action: "role", operatorId: member._id, role: member.role === "admin" ? "operator" : "admin" }); })}>Change role</Button></div>}</div>)}<p className="text-sm text-slate-600">Venue fee collections: {money(data.stats.reduce((total, row) => total + row.collectedPaise, 0))}. This is venue cash, not SafeTag platform revenue.</p></section></div></details>}
        </>}
        {!data && !error ? <div className="space-y-3" aria-busy="true"><div className="h-24 animate-pulse rounded-2xl bg-slate-200" /><div className="h-72 animate-pulse rounded-2xl bg-slate-200" /><p className="text-sm text-slate-500">Counter load ho raha hai...</p></div> : <><div className="flex gap-2 lg:hidden"><button type="button" onClick={() => setMobileTab("checkin")} className={`min-h-11 flex-1 rounded-xl border px-3 py-2 text-sm font-bold ${mobileTab === "checkin" ? "border-[#002858] bg-[#002858] text-white" : "border-slate-300 bg-white text-slate-700"}`}>New check-in</button><button type="button" onClick={() => setMobileTab("return")} className={`min-h-11 flex-1 rounded-xl border px-3 py-2 text-sm font-bold ${mobileTab === "return" ? "border-[#002858] bg-[#002858] text-white" : "border-slate-300 bg-white text-slate-700"}`}>Storage &amp; return</button></div><div className="mt-4 grid items-start gap-6 lg:mt-0 lg:grid-cols-2">
          <form onSubmit={checkin} className={`${card} space-y-4 ${mobileTab === "return" ? "hidden lg:block" : ""}`}><div className="flex items-center gap-3"><Package className="text-cyan-600" /><h2 className="text-xl font-bold">New check-in / Naya deposit</h2></div>
            <p className="text-sm text-slate-500">Registration does not confirm physical custody. Fee: {money(data?.operations?.feePaise || 0)}. {data?.operations?.pricingTerms}</p>
            <div className="flex flex-wrap items-center gap-2 text-xs font-bold">{["Visitor", "Guardian", "Items", "Photo", "Message"].map((name, i) => <button key={name} type="button" disabled={!canGoToStep(i + 1)} onClick={() => setStep(i + 1)} className={`rounded-full px-2.5 py-1 disabled:opacity-50 ${step === i + 1 ? "bg-cyan-700 text-white" : step > i + 1 ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-500"}`}>{i + 1}. {name}</button>)}<span className="ml-auto text-slate-500">Step {step} of 5</span></div>
            {step === 1 && <>
              <div className="rounded-xl border border-slate-200 p-3">
                <p className="font-bold">ID card scan (optional)</p>
                <p className="mt-1 text-sm text-slate-500">Aadhaar / PAN / admit card / I-card ki photo lein — naam aur number apne aap bhar jayega. Bina ID ke bhi check-in ho sakta hai. Card ki photo save nahi hoti.</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <InPageCamera onCapture={(dataUrl) => void processIdScan(dataUrl)} />
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold"><ScanLine className="size-4" />Gallery se chunein<input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void scanIdCard(f); }} /></label>
                </div>
                {idScanState === "checking" && <p className="mt-2 text-sm text-slate-500">ID scan kar raha hai...</p>}
                {idScanState === "unavailable" && <p className="mt-2 text-sm text-slate-500">ID scan available nahi — details manually bharein.</p>}
                {hasId && <>
                  <p className="mt-2 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900">OCR se bhara — galat ho to theek karein. {idScan.idType ? ID_TYPE_LABELS[idScan.idType] : "ID card"}{idScan.idMasked ? ` (${idScan.idMasked})` : ""}</p>
                  <label className={`${label} mt-2`}>ID par naam (OCR se, theek kar sakte hain)<Input value={idScan.idHolderName} onChange={(e) => setIdScan({ ...idScan, idHolderName: e.target.value })} /></label>
                  <button type="button" className="text-sm text-red-700" onClick={() => { setIdScan({ idType: "", idHolderName: "", idMasked: "", idHash: "", idConsent: false }); setIdScanState("idle"); }}>ID hatayein</button>
                  <label className="mt-2 flex gap-2 text-sm"><input type="checkbox" checked={idScan.idConsent} onChange={(e) => setIdScan({ ...idScan, idConsent: e.target.checked })} />ID sirf saman wapas dene ke liye use hoga. Poora number save nahi hota — sirf aakhri 4 digit. Aadhaar dena zaroori nahi — PAN / admit card / I-card bhi chalega.</label>
                  {!idScan.idConsent && <p className="mt-1 text-sm text-amber-800">ID use karne ke liye upar consent tick karein.</p>}
                </>}
              </div>
              <label className={label}>Visitor name / Naam<Input required value={form.visitorName} onChange={(e) => setForm({ ...form, visitorName: e.target.value })} /></label>
              <label className={label}>Visitor phone / Mobile<Input required type="tel" autoComplete="tel" value={form.visitorPhone} onChange={(e) => setForm({ ...form, visitorPhone: e.target.value })} /></label>
              <label className={label}>Visitor email (optional)<Input type="email" autoComplete="email" placeholder="visitor@example.com" value={form.visitorEmail} onChange={(e) => setForm({ ...form, visitorEmail: e.target.value })} /></label>
              {!visitorEmailOk && <p className="text-sm text-red-700">Sahi email likhein, jaise visitor@example.com</p>}
              <label className="flex gap-2 text-sm"><input type="checkbox" checked={form.visitorConsent} onChange={(e) => setForm({ ...form, visitorConsent: e.target.checked })} />Visitor opted in to transactional WhatsApp updates; STOP opts out.</label>
            </>}
            {step === 2 && <>
              <label className={label}>Guardian email (optional)<Input type="email" autoComplete="email" placeholder="parents@example.com" value={form.guardianEmail} onChange={(e) => setForm({ ...form, guardianEmail: e.target.value })} /></label>
              {!guardianEmailOk && <p className="text-sm text-red-700">Sahi email likhein, jaise parents@example.com</p>}
              <label className={label}>Guardian phone (optional)<Input type="tel" value={form.guardianPhone} onChange={(e) => setForm({ ...form, guardianPhone: e.target.value })} /></label>
              <label className="flex gap-2 text-sm"><input type="checkbox" checked={form.guardianConsent} onChange={(e) => setForm({ ...form, guardianConsent: e.target.checked })} />Guardian has explicitly opted in. Contact is optional.</label>
              <p className="text-sm text-slate-500">Guardian email par deposit ki jaankari email se jayegi; WhatsApp message bhi jaata hai.</p>
            </>}
            {step === 3 && <>
              <fieldset className="space-y-3"><legend className="mb-2 font-bold">Kya saman jama karna hai? / Select items</legend>{items.map((item, index) => <div key={index} className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-[1fr_5rem]">
                <label className={label}>Item {index + 1}{acceptedItems.length ? <select value={item.name} onChange={(e) => setItems(items.map((v, i) => i === index ? { ...v, name: e.target.value } : v))} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-base">{itemOptions(item.name).map((v) => <option key={v}>{v}</option>)}</select> : <Input required value={item.name} onChange={(e) => setItems(items.map((v, i) => i === index ? { ...v, name: e.target.value } : v))} />}</label>
                <label className={label}>Quantity<Input type="number" min={1} max={20} value={item.quantity} onChange={(e) => setItems(items.map((v, i) => i === index ? { ...v, quantity: Number(e.target.value) } : v))} /></label>
                <label className={`${label} sm:col-span-2`}>Visible condition / Damage<Input required value={item.condition} onChange={(e) => setItems(items.map((v, i) => i === index ? { ...v, condition: e.target.value } : v))} /></label>
                <label className={`${label} sm:col-span-2`}>Notes<Input value={item.notes} onChange={(e) => setItems(items.map((v, i) => i === index ? { ...v, notes: e.target.value } : v))} /></label>
                {items.length > 1 && <button type="button" className="text-left text-sm text-red-700" onClick={() => setItems(items.filter((_, i) => i !== index))}>Remove item</button>}
              </div>)}</fieldset>
              <Button type="button" variant="outline" onClick={() => setItems([...items, newItem()])}>Add item</Button>
            </>}
            {step === 4 && <>
              <div className="grid gap-2">
                <p className="flex items-center gap-2 text-sm font-semibold text-slate-700"><Camera className="size-4" />Item photo / Saman ki photo</p>
                <div className="flex flex-wrap items-center gap-2">
                  <InPageCamera onCapture={(dataUrl) => void processItemPhoto(dataUrl, "camera-photo.jpg")} />
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold">Gallery se chunein<input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void detectPhoto(f); }} /></label>
                </div>
              </div>
              {stepPhotoPreview && <img src={stepPhotoPreview} alt="Item photo preview" className="max-h-64 w-full rounded-xl object-contain" />}
              {stepPhoto && <button type="button" className="text-sm text-red-700" onClick={() => { setStepPhoto(""); setStepPhotoPreview(""); setAiSuggestions([]); setAiState("idle"); }}>Remove photo</button>}
              {aiState === "checking" && <p className="text-sm text-slate-500">AI photo check kar raha hai...</p>}
              {aiState === "done" && aiSuggestions.length > 0 && <>
                <p className="text-sm text-slate-500">Tap karein to item mein lagayein:</p>
                <div className="flex flex-wrap gap-2">{aiSuggestions.map((s) => <button key={s} type="button" onClick={() => setItems((current) => current.map((item, i) => i === 0 ? { ...item, name: s } : item))} className="rounded-full border border-emerald-300 bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-200">AI: {s} +</button>)}</div>
                {aiMatched.length > 0 ? <p className="rounded-xl bg-emerald-50 p-3 text-sm font-bold text-emerald-900">✓ AI matched: {aiMatched.join(", ")} — selected item se mil gaya.</p> : <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">AI ne {aiSuggestions.join(", ")} suggest kiya — selected item se match nahi hua. Saman khud check karein.</p>}
              </>}
              {aiState === "done" && aiSuggestions.length === 0 && <p className="text-sm text-slate-500">AI ko photo mein koi item nahi mila. Items khud check karein.</p>}
              {aiState === "unavailable" && <p className="text-sm text-slate-500">AI unavailable. Select items manually / Items manually chunein.</p>}
              <p className="text-sm text-slate-500">Suggestions only. Operator must inspect and confirm actual items.</p>
              {!stepPhoto && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Saman ki photo lena zaroori hai — ek baar photo lein, yehi photo check-in, store aur receipt sab ke liye use hogi.</p>}
            </>}
            {step === 5 && <>
              <div className="rounded-2xl bg-[#075E54] p-4 text-sm text-white"><p className="font-bold">Parents ko yeh message jaayega (WhatsApp + email):</p><p className="mt-3">Namaste! Aapke ward {form.visitorName || "[NAME]"} ka saman physical acceptance ke baad {data?.venue.name || "[VENUE]"} par jama hoga.</p><p className="mt-2">Items: {items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}<br />Token: Will be generated</p>{form.visitorEmail && <p className="mt-2">Visitor email: {form.visitorEmail}</p>}{form.guardianEmail && <p className="mt-2">Guardian email: {form.guardianEmail}</p>}<p className="mt-2 text-right">✓✓ Preview only</p></div>
              {(form.visitorEmail || form.guardianEmail) && <p className="text-sm text-slate-500">Deposit ki jaankari email se bhi jayegi — venue, items, jama karne ka time aur token number email mein hoga; WhatsApp message bhi jaata hai.</p>}
              {!locationsReady && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Locations set nahi hain. Manager Venue settings mein jaakar racks add karein — tabhi Register chalega.</p>}
                          </>}
            <div className="sticky bottom-0 z-10 -mx-5 -mb-5 flex gap-2 border-t border-slate-200 bg-white/95 px-5 py-3 backdrop-blur sm:static sm:mx-0 sm:mb-0 sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
              {step > 1 && <Button type="button" variant="outline" className="min-h-14" onClick={() => setStep(step - 1)}>Back</Button>}
              {step < 5 && <Button type="button" className="min-h-14 flex-1" disabled={step === 1 ? !step1Ok || !visitorEmailOk || (hasId && !idScan.idConsent) : step === 2 ? !guardianEmailOk : step === 3 ? !step3Ok : step === 4 ? !stepPhoto : false} onClick={() => setStep(step + 1)}>Next</Button>}
              {step === 5 && <Button type="submit" className="min-h-14 flex-1" disabled={busy || !online || !requestKey || !locationsReady}>{busy ? "Saving..." : "Register / Details save karein"}</Button>}
            </div>
            {selected && <><button type="button" className="text-sm text-blue-800 underline" onClick={() => setConfirmAction("another")}>Start another visitor</button>{confirmAction === "another" && <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm"><p className="font-bold text-amber-900">Start a different visitor? Retry the same request after a network error instead.</p><div className="mt-2 flex gap-2"><Button type="button" size="sm" onClick={() => { setConfirmAction(null); setMobileTab("checkin"); clearDraft(); setRequestKey(crypto.randomUUID()); setForm({ visitorName: "", visitorPhone: "", visitorEmail: "", guardianPhone: "", guardianEmail: "", visitorConsent: false, guardianConsent: false }); setItems([newItem()]); setSelected(null); setReceipt(null); setEmailStatus(null); setReturnEmailStatus(null); setStep(1); setStepPhoto(""); setStepPhotoPreview(""); setAiSuggestions([]); setAiState("idle"); setPhotoAsset(""); setLocation(""); setIdScan({ idType: "", idHolderName: "", idMasked: "", idHash: "", idConsent: false }); setIdScanState("idle"); setIdVerifyToken(""); setIdVerifyResult(null); setIdVerifyState("idle"); }}>Haan, naya visitor shuru karein</Button><Button type="button" size="sm" variant="outline" onClick={() => setConfirmAction(null)}>Cancel</Button></div></div>}</>}
          </form>

          <section className={`${card} space-y-4 ${mobileTab === "checkin" ? "hidden lg:block" : ""}`}><h2 className="text-xl font-bold">Storage and verified return</h2>
            <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Return ke liye ID dikhana zaroori hai — coupon se record milega, lekin saman ID verify hone par hi milega. Aadhaar zaroori nahi, koi bhi ID chalegi.</p>
            <Button variant="outline" onClick={() => setScanning(!scanning)}>{scanning ? "Close camera" : "Scan collection coupon"}</Button>
            {scanning && <div className="max-w-sm"><Scanner onScan={(codes) => codes[0]?.rawValue && scan(codes[0].rawValue)} onError={() => { setError("Camera unavailable. Enter the collection code manually."); setScanning(false); }} /></div>}
            {!selected ? <p className="text-sm text-slate-500">Register a visitor or select a record below. Name/phone search never authorizes release.</p> : <>
              <div className="rounded-xl bg-slate-50 p-4"><p className="font-mono font-bold text-blue-900">{selected.receiptNumber}</p><h3 className="mt-2 text-lg font-bold">{selected.visitorName}</h3><p className="text-sm text-slate-600">{selected.visitorPhone} · {selected.state}</p><p className="mt-2 font-bold">Location: {selected.location || "Not accepted yet"}</p><p className="mt-1 text-sm">Fee: {money(selected.amountPaise)} · {selected.paymentState}</p></div>
              <ul className="space-y-2 text-sm">{selected.items.map((item, index) => <li key={index}>{item.quantity} × {item.name} · {item.condition}{item.notes && ` · ${item.notes}`}</li>)}</ul>
              {selected.photoPath && <Image unoptimized width={640} height={480} src={selected.photoPath} alt="Private operator photo of deposited items" className="max-h-64 w-full rounded-xl object-contain" />}
              {selected.state === "REGISTERED" && <>
                {photoAsset ? <p className="text-sm text-emerald-700">Private photo saved ✓ (Step 4 wali photo)</p> : stepPhoto ? <div className="grid gap-2"><p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Photo abhi server par save nahi hui — Step 4 wali photo dobara bhejein.</p><Button type="button" variant="outline" disabled={busy} onClick={() => void retryStepPhoto()}>Photo dobara bhejein / Retry photo upload</Button></div> : <div className="grid gap-2"><p className="text-sm font-semibold text-slate-700">Item photo — is record ki ek hi photo</p><div className="flex flex-wrap items-center gap-2"><InPageCamera onCapture={(dataUrl) => void uploadDataUrl(dataUrl)} /><label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold"><ScanLine className="size-4" />Gallery se chunein<input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} /></label></div></div>}
                <label className={label}>Physical rack / bin<select value={location} onChange={(e) => setLocation(e.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-base"><option value="">Choose free location</option>{data?.operations?.locations.filter((v) => !data.occupied.includes(v)).map((v) => <option key={v}>{v}</option>)}</select></label>
                <p className="text-sm text-slate-500">Tap karne ka matlab: aapne saman check kiya, photo li, aur physically selected location par rakh diya. AI sirf suggest karta hai — final check aapka hai.</p>
                <Button className="min-h-14 w-full" disabled={busy || !location} onClick={() => run(() => action({ action: "store", photoAsset, location, physicalAcceptance: true, itemsVerified: true }))}>Approve & store / Saman jama hua</Button>
                {!photoAsset && <p className="text-sm text-amber-800">{stepPhoto ? "Photo pending — Step 4 wali photo hi store ke liye use hogi. Approve & store photo ke bina bhi chalega." : "Is record ki photo abhi nahi hai — upar se ek photo lein. Approve & store photo ke bina bhi chalega."}</p>}
              </>}
              {selected.state === "STORED" && <>
                {selected.paymentState === "pending" && <><Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmAction("cash")}>Record cash received / Cash mila</Button>{confirmAction === "cash" && <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm"><p className="font-bold text-amber-900">Confirm {money(selected.amountPaise)} cash physically received?</p><div className="mt-2 flex gap-2"><Button type="button" size="sm" onClick={() => { setConfirmAction(null); run(() => action({ action: "payment", state: "paid", method: "cash", reference: selected.receiptNumber, reason: "Cash physically counted at counter" })); }}>Haan, cash mil gaya</Button><Button type="button" size="sm" variant="outline" onClick={() => setConfirmAction(null)}>Cancel</Button></div></div>}</>}
                <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Compare photo, quantities and condition. Do not release based on a name or phone search alone.</p>
                <label className={label}>Separate collection code / Printed coupon<Input value={collectionCode} autoComplete="off" onChange={(e) => setCollectionCode(e.target.value.trim())} /></label>
                <div className="rounded-xl border border-slate-200 p-3">
                  <p className="font-bold">ID card se verify karein</p>
                  <p className="mt-1 text-sm text-slate-500">{(selected.idType || selected.idMasked || selected.idHolderName) ? <>Visitor wahi {selected.idType ? ID_TYPE_LABELS[selected.idType] : "ID card"}{selected.idMasked ? ` (${selected.idMasked})` : ""} dikhaye — scan karke match hoga, tabhi return hoga. Card ki photo save nahi hoti.</> : "Visitor koi bhi ID card dikhaye (Aadhaar, PAN, admit card, I-card) — scan karke naam match hoga, tabhi return hoga. Card ki photo save nahi hoti."}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <InPageCamera disabled={idVerifyState === "checking"} onCapture={(dataUrl) => void processIdVerify(dataUrl)} />
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm font-bold"><ScanLine className="size-4" />Gallery se chunein<input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={idVerifyState === "checking"} onChange={(e) => { const f = e.target.files?.[0]; if (f) void verifyIdCard(f); }} /></label>
                  </div>
                  {idVerifyState === "checking" && <p className="mt-2 text-sm text-slate-500">ID verify kar raha hai...</p>}
                  {idVerifyResult && <p className={`mt-2 rounded-xl p-3 text-sm font-bold ${idVerifyResult.matched ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"}`}>{idVerifyResult.matched ? `✓ ID match hua — ${idVerifyResult.reason === "hash" ? "Number match hua" : idVerifyResult.reason === "name-masked" ? "Naam + aakhri 4 digit match hue" : "Naam match hua (ID dekha gaya)"}${idVerifyResult.matchedName ? ` (${idVerifyResult.matchedName})` : ""}` : "Yeh card is saman se match nahi hua — sahi ID dobara scan karein ya manager ko bulayein"}</p>}
                </div>
                <label className="flex gap-2 text-sm"><input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} />Items match the record and have been physically handed to the ID-verified visitor.</label>
                <Button type="button" className="min-h-14 w-full" disabled={busy || !verified || !idVerifyToken} onClick={() => setConfirmAction("return")}>Mark Returned / Saman wapas diya</Button>
                {!busy && !idVerifyToken && <p className="text-sm text-amber-800">Pehle upar ID card scan se verify karein — bina ID verify ke return nahi hoga. Coupon se sirf record milta hai.</p>}
                {!busy && idVerifyToken && !verified && <p className="text-sm text-amber-800">Upar wala handover checkbox tick karein — saman physically de diya, ye confirm karein.</p>}
                {confirmAction === "return" && <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm"><p className="font-bold text-amber-900">Have you physically returned all items to {selected.visitorName}?</p><div className="mt-2 flex gap-2"><Button type="button" size="sm" onClick={() => { setConfirmAction(null); run(() => action({ action: "return", requestKey: returnKey, collectionCode: collectionCode || "", idVerifyToken: idVerifyToken || "", physicalHandover: true, itemsVerified: true })); }}>Haan, saman wapas diya</Button><Button type="button" size="sm" variant="outline" onClick={() => setConfirmAction(null)}>Cancel</Button></div></div>}
              </>}
              {selected.state === "RETURNED" && <p className="rounded-xl bg-emerald-50 p-4 font-bold text-emerald-900">Returned. Collection authorization expired. {date(selected.returnedAt)}</p>}
              {selected.incident && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-900">OPEN INCIDENT: {selected.incident}</p>}
              {receipt?.receiptPath && <Link className="inline-block text-sm font-bold text-blue-800 underline" href={receipt.receiptPath} target="_blank">Open masked visitor receipt</Link>}
              {receipt?.collectionCode && selected.state === "STORED" && <div className="rounded-xl border border-cyan-200 bg-cyan-50 p-4"><p className="text-sm font-bold">Issue printed collection coupon to visitor</p><label className="mt-3 flex items-center gap-2 text-sm">Printer width<select value={printer} onChange={(e) => setPrinter(e.target.value as "58mm" | "80mm")} className="text-base"><option>58mm</option><option>80mm</option></select></label><Button className="mt-3" onClick={() => window.print()}>Print receipt + collection coupon</Button></div>}
              <details><summary className="cursor-pointer text-sm font-bold">Incident / Cancellation {manager && "/ Manager controls"}</summary><div className="mt-3 grid gap-3">{!manager && <p className="text-sm text-slate-500">Manager wale options (replacement coupon, resolve, waiver, retry) sirf venue manager ko dikhte hain — operator ko nahi.</p>}<label className={label}>Audit reason<textarea className="rounded-lg border p-3 text-base" value={reason} onChange={(e) => setReason(e.target.value)} /></label><p className="text-sm text-slate-500">Reason kam se kam 10 akshar ka likhein — tabhi neeche wale buttons chalenge.</p><Button variant="outline" disabled={busy || reason.length < 10} onClick={() => run(() => action({ action: "incident", reason }))}>Report incident</Button>{selected.state === "REGISTERED" && <Button variant="outline" disabled={busy || reason.length < 10} onClick={() => run(() => action({ action: "cancel", reason }))}>Cancel registration</Button>}{manager && <><label className={label}>Lost receipt: verification evidence (do not store full ID numbers)<textarea className="rounded-lg border p-3 text-base" value={verification} onChange={(e) => setVerification(e.target.value)} /></label><p className="text-sm text-slate-500">Replacement coupon ke liye reason aur verification evidence dono 15+ akshar chahiye.</p><Button variant="outline" disabled={busy || reason.length < 15 || verification.length < 15} onClick={() => run(() => action({ action: "replace", reason, verification }))}>Approve replacement collection coupon</Button><Button variant="outline" disabled={busy || reason.length < 10} onClick={() => run(() => action({ action: "resolve", reason }))}>Resolve incident</Button><Button variant="outline" disabled={busy || reason.length < 10} onClick={() => run(() => action({ action: "payment", state: selected.paymentState === "paid" ? "refunded" : "waived", method: "manual", reference: selected.receiptNumber, reason }))}>Manager waiver / Refund</Button>{failedNotifications > 0 ? <p className="text-sm text-amber-800">{failedNotifications} notification{failedNotifications > 1 ? "s" : ""} fail hui ya configure nahi hui — upar reason likhkar Retry dabayein. WhatsApp configure nahi hai to retry bhi fail hoga; pehle Twilio setup karvayein.</p> : pendingNotifications > 0 ? <p className="text-sm text-slate-500">Notifications abhi queue mein hain (pending) — apne aap dobara try hongi. Retry sirf fail hui notifications ke liye hai.</p> : <p className="text-sm text-slate-500">Is record ki koi pending ya fail notification nahi hai.</p>}<Button variant="outline" disabled={busy || reason.length < 10} onClick={() => run(async () => { await send("/api/pilot/notifications/retry", { recordId: selected.id, reason }); setNotice("Retry queued. This is not delivery confirmation."); })}>Retry failed notification</Button></>}</div></details>
              <details><summary className="cursor-pointer text-sm font-bold">Audit trail and notification states</summary><ul className="mt-3 space-y-2 text-xs">{selected.events.map((v, i) => <li key={i}>{date(v.at)} · {v.action} · {v.reason}</li>)}{selected.notifications.map((v, i) => <li key={i}>{v.audience} · {v.event}: {v.state} {v.errorCode || ""}</li>)}</ul></details>
            </>}
          </section>
        </div></>}
        <section id="records" className={`${card} scroll-mt-20 space-y-4`}><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-xl font-bold">Deposits and shift handover</h2>{manager && <a className="text-sm font-bold text-blue-900 underline" href="/api/pilot/export">Export CSV (500 rows/page)</a>}</div><div className="flex flex-wrap gap-3"><label className={`${label} min-w-0 flex-1`}>Search by token / Name / Phone / Rack<Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></label><label className={label}>Status<select className="min-h-11 rounded-lg border bg-white px-3 text-base" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }}><option value="">All states</option>{["REGISTERED", "STORED", "RETURNED", "CANCELLED"].map((v) => <option key={v}>{v}</option>)}</select></label></div><div className="grid gap-3 md:grid-cols-2">{data?.records.map((record) => <button key={record.id} className="rounded-xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-[#002858]/50 hover:shadow-md focus-visible:outline-[#002858]" onClick={() => run(() => selectRecord(record))}><span className="font-mono text-sm font-bold text-blue-900">{record.receiptNumber}</span><span className="mt-2 block font-bold">{record.visitorName}</span><span className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600"><span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${stateChip[record.state]}`}>{record.state}</span><span>{record.location || "Not stored"}</span></span>{record.state === "STORED" && now - new Date(record.storedAt!).getTime() > 10_800_000 && <span className="mt-2 block text-sm font-bold text-red-700">Overdue &gt;3h / Saman lena baki</span>}{record.state === "REGISTERED" && <span className="mt-2 block text-sm font-bold text-amber-800">Abhi store nahi hua — kholein aur Approve &amp; store karein</span>}</button>)}</div>{data?.records.length === 0 && <p>No matching records / Abhi koi record nahi hai.</p>}<div className="flex items-center gap-3"><Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button><p className="text-sm">Page {page} · {data?.total || 0} records</p><Button variant="outline" disabled={!data || page * 25 >= data.total} onClick={() => setPage(page + 1)}>Next</Button></div></section>
        
      </div>
      {selected && receipt?.collectionCode && selected.state === "STORED" && <div className="pilot-print-only" style={{ width: printer }}><h1>SAFETAG</h1><p>{data?.venue.name} · {data?.venue.city}</p><h2>{selected.receiptNumber}</h2><p>{selected.visitorName} · {selected.visitorPhone}</p><p>Stored: {date(selected.storedAt)}</p><ul>{selected.items.map((item, index) => <li key={index}>{item.quantity} × {item.name} · {item.condition}</li>)}</ul><p>{money(selected.amountPaise)} · {selected.paymentState}</p><p>{selected.pricingTerms}</p>{selected.idType ? <p>Return: ID verify zaroori — {ID_TYPE_LABELS[selected.idType]}{selected.idMasked ? ` (${selected.idMasked})` : ""} ya koi bhi ID; coupon se sirf record milega</p> : <p>Return: ID verify zaroori — koi bhi ID dikhaye; coupon se sirf record milega</p>}<QRCodeSVG value={`${typeof window !== "undefined" ? window.location.origin : ""}${receipt.receiptPath}`} size={140} /><p>Receipt view / Status dekhein</p><hr /><h2>COLLECTION COUPON</h2><p>Keep this coupon private. Show it at the counter. Is slip ko sambhal kar rakhein.</p><QRCodeSVG value={`STC:${selected.id}:${receipt.collectionCode}`} size={140} /><p className="break-all">{receipt.collectionCode}</p><p>Lost coupon? Manager verification required.</p></div>}
      <style jsx global>{`.pilot-print-only { display: none; } @media print { @page { margin: 2mm; } body { background: white !important; color: black !important; } body > * { visibility: hidden; } .pilot-no-print { display: none !important; } .pilot-print-only, .pilot-print-only * { visibility: visible; } .pilot-print-only { display: block; position: absolute; top: 0; left: 0; padding: 2mm; max-width: 100%; font: 11px/1.5 monospace; overflow-wrap: anywhere; } .pilot-print-only svg { max-width: 100%; height: auto; display: block; margin: 8px auto; } } @media (prefers-reduced-motion: reduce) { * { animation: none !important; scroll-behavior: auto !important; } }`}</style>
    </main>
  </div>;
}
