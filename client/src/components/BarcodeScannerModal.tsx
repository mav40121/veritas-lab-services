// client/src/components/BarcodeScannerModal.tsx
//
// parking-lot #29 Phase 3B: VeritaStock camera scanner.
//
// Two modes:
//
//   mode="scan": full scan workflow. The action picker
//   (decrement / increment / lookup_only / correction) is at the
//   top; the camera viewport is below; each scan POSTs to
//   /api/inventory/scan and pushes a result card into a stack
//   below the viewport. Unknown barcode shows a "Bind to item?"
//   inline panel; picking an item PUTs barcode_value to
//   /api/inventory/:id and the user can re-scan to decrement.
//
//   mode="bind": no /api/inventory/scan call. First successful
//   decode fires onBindComplete(value) and closes the modal so
//   the parent form can write the barcode_value into its state.
//   Used by the "Scan to bind" mini-button on the Item Edit
//   dialog.
//
// Layout: full-screen on viewports below 768px (mobile), centered
// 600-ish modal on desktop. Camera viewport is a fixed 4:3 box so
// label aiming feels the same regardless of device.
//
// Lifecycle: useEffect mount instantiates Html5Qrcode, requests
// the rear-facing camera, registers onScanSuccess. useEffect
// unmount stops AND clears the scanner so opening the modal
// twice in one session does not throw "camera in use".

import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Camera, Check, AlertCircle, X, Tag, ImagePlus, Plus } from "lucide-react";
import type { Gs1Data } from "@shared/gs1";
import { insertGsOnCtrlBracket, describeGs1 } from "@/lib/gs1Input";

const SCANNER_ELEMENT_ID = "vls-barcode-scanner";
const FILE_SCAN_ELEMENT_ID = "vls-file-scan-container";
const DUPLICATE_SCAN_COOLDOWN_MS = 1500;

// BUG-166 (2026-11-10): html5-qrcode's stop() THROWS, synchronously and as a string ("Cannot stop, scanner is not
// running or paused."), when the camera isn't running: it never started (refused, unsupported, no camera) or is still
// starting. Called bare in the effect cleanup on close, the throw reached the error boundary and replaced the page with
// "Something went wrong". Every stop on close goes through here. A scanner still starting is stopped by init() once its
// start() resolves (the `cancelled` check), so nothing is left holding the camera.
function stopScannerQuietly(s: any): void {
  if (!s || typeof s.stop !== "function") return;
  let stopping: unknown;
  try {
    stopping = s.stop();
  } catch {
    return; // not running: nothing holds the camera
  }
  Promise.resolve(stopping)
    .then(() => { try { s.clear?.(); } catch { /* element already gone */ } })
    .catch(() => {});
}

export type ScanAction = "decrement" | "increment" | "lookup_only" | "correction";

interface InventoryLite {
  id: number;
  item_name: string;
  catalog_number?: string | null;
  vendor?: string | null;
  storage_location?: string | null;
  barcode_value?: string | null;
  gtin?: string | null;
}

interface ScanResultCard {
  id: string;            // local uuid for React key
  status: "ok" | "reorder" | "unknown" | "error";
  itemName: string | null;
  barcodeValue: string;
  qtyBefore: number | null;
  qtyAfter: number | null;
  needsReorder: boolean;
  message: string | null;
  scanEventId: number | null;
  at: number;
}

interface Props {
  open: boolean;
  onClose: () => void;
  mode: "scan" | "bind";
  apiBase: string;
  authHeaders: () => Record<string, string>;
  inventory: InventoryLite[];
  activeLabId?: number | null;
  onScanComplete?: () => void;          // called after each successful scan in mode="scan", so parent can refresh list
  onBindComplete?: (value: string) => void; // called in mode="bind" with the captured barcode value
  // B18: a manufacturer's GS1 barcode whose GTIN no item has. A person who edits items may attach the GTIN to an item
  // (canEditItems) or add a new item from it (onCreateFromScan); nothing is matched for them.
  canEditItems?: boolean;
  onCreateFromScan?: (scan: { gtin: string; lot: string | null; expiry: string | null }) => void;
}

export default function BarcodeScannerModal({
  open,
  onClose,
  mode,
  apiBase,
  authHeaders,
  inventory,
  activeLabId,
  onScanComplete,
  onBindComplete,
  canEditItems = false,
  onCreateFromScan,
}: Props) {
  const { toast } = useToast();
  // B18: the GS1 reading of an unknown scan (its GTIN is on no item here); drives the attach-GTIN panel.
  const [unknownGs1, setUnknownGs1] = useState<Gs1Data | null>(null);

  const scannerRef = useRef<any>(null);
  const lastScanRef = useRef<{ value: string; at: number }>({ value: "", at: 0 });

  const [action, setAction] = useState<ScanAction>("decrement");
  const [results, setResults] = useState<ScanResultCard[]>([]);
  const [unknownBarcode, setUnknownBarcode] = useState<string | null>(null);
  const [bindQuery, setBindQuery] = useState("");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  // 2026-06-08: typed fallback for iOS Safari where the camera decoder
  // is unreliable. The tech types the VLS code on the label and submits;
  // same handleScan() pipeline as a camera decode, so the action picker,
  // bind panel, and result cards all behave identically.
  const [typedBarcode, setTypedBarcode] = useState("");
  // 2026-06-08: native-camera capture fallback. iPhone barcode scanner
  // apps work because they use AVFoundation directly. We can get close
  // by delegating to the iOS native camera via <input capture> — the
  // user taps a button, iOS opens the native camera app, snaps a
  // photo, and we decode the still image. html5-qrcode's scanFile()
  // decodes a single image off the main video stream, so we stop the
  // live scanner first to avoid getUserMedia conflicts, decode the
  // capture, then restart the live scanner if it was running.
  const captureInputRef = useRef<HTMLInputElement | null>(null);
  const [isDecodingCapture, setIsDecodingCapture] = useState(false);

  // Pause the camera scan callback while the bind panel is open so the
  // tech can search the inventory list without the next frame firing
  // another scan event.
  const paused = !!unknownBarcode;
  const pausedRef = useRef(paused);
  useEffect(() => { pausedRef.current = paused; }, [paused]);

  const handleScan = useCallback(
    async (decoded: string) => {
      const now = Date.now();
      if (pausedRef.current) return;
      if (
        decoded === lastScanRef.current.value &&
        now - lastScanRef.current.at < DUPLICATE_SCAN_COOLDOWN_MS
      ) {
        return;
      }
      lastScanRef.current = { value: decoded, at: now };

      // Bind mode: just pass the value up and close.
      if (mode === "bind") {
        onBindComplete?.(decoded);
        onClose();
        return;
      }

      // Scan mode: POST /api/labs/:labId/inventory/scan when activeLabId
      // is set (Tier 2 multi-lab path) so the server reads by lab_id, not
      // the legacy account_id. Falls back to /api/inventory/scan when no
      // active lab is resolved (unauthed kiosk uses a different path).
      try {
        const scanUrl = activeLabId
          ? `${apiBase}/api/labs/${activeLabId}/inventory/scan`
          : `${apiBase}/api/inventory/scan`;
        const res = await fetch(scanUrl, {
          method: "POST",
          headers: { ...authHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({ barcode_value: decoded, action }),
        });
        if (res.status === 404) {
          const miss = await res.json().catch(() => ({} as any));
          // B18: a manufacturer's GS1 barcode that breaks a GS1 rule is reported, never bound as a barcode value.
          if (miss?.gs1_error) {
            setResults((prev) => [
              { id: `gs1err-${now}`, status: "error", itemName: null, barcodeValue: decoded, qtyBefore: null, qtyAfter: null, needsReorder: false,
                message: `Couldn't read this manufacturer barcode: ${miss.gs1_error}`, scanEventId: null, at: now },
              ...prev,
            ]);
            return;
          }
          // B18: a GS1 barcode whose GTIN no item has. The person chooses the item (or adds one); nothing is matched for them.
          if (miss?.gs1?.gtin) {
            setUnknownGs1(miss.gs1 as Gs1Data);
            setUnknownBarcode(decoded);
            setResults((prev) => [
              { id: `${decoded}-${now}`, status: "unknown", itemName: null, barcodeValue: decoded, qtyBefore: null, qtyAfter: null, needsReorder: false,
                message: `No item has GTIN ${miss.gs1.gtin} yet. Choose the item it belongs to.`, scanEventId: null, at: now },
              ...prev,
            ]);
            return;
          }
          // Unknown barcode. Pause the camera (via pausedRef set by
          // the unknownBarcode state) and show the bind panel.
          setUnknownBarcode(decoded);
          setResults((prev) => [
            {
              id: `${decoded}-${now}`,
              status: "unknown",
              itemName: null,
              barcodeValue: decoded,
              qtyBefore: null,
              qtyAfter: null,
              needsReorder: false,
              message: "Barcode not bound. Pick an item to bind it to.",
              scanEventId: null,
              at: now,
            },
            ...prev,
          ]);
          return;
        }
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          setResults((prev) => [
            {
              id: `err-${now}`,
              status: "error",
              itemName: null,
              barcodeValue: decoded,
              qtyBefore: null,
              qtyAfter: null,
              needsReorder: false,
              message: err.error || `HTTP ${res.status}`,
              scanEventId: null,
              at: now,
            },
            ...prev,
          ]);
          return;
        }
        const data = await res.json();
        setResults((prev) => [
          {
            id: `${data.scan_event_id ?? decoded}-${now}`,
            status: data.needs_reorder ? "reorder" : "ok",
            itemName: data.item?.item_name ?? null,
            barcodeValue: decoded,
            qtyBefore: data.quantity_before ?? null,
            qtyAfter: data.quantity_after ?? null,
            needsReorder: !!data.needs_reorder,
            message: [
              data.gs1 ? `Matched by ${describeGs1(data.gs1)}` : null,
              data.needs_reorder ? `Now at or below reorder point (par ${data.reorder_point ?? "?"})` : null,
            ].filter(Boolean).join(". ") || null,
            scanEventId: data.scan_event_id ?? null,
            at: now,
          },
          ...prev,
        ]);
        onScanComplete?.();
      } catch (e: any) {
        setResults((prev) => [
          {
            id: `neterr-${now}`,
            status: "error",
            itemName: null,
            barcodeValue: decoded,
            qtyBefore: null,
            qtyAfter: null,
            needsReorder: false,
            message: e?.message || "Network error",
            scanEventId: null,
            at: now,
          },
          ...prev,
        ]);
      }
    },
    [action, apiBase, authHeaders, mode, onBindComplete, onClose, onScanComplete]
  );

  // Camera lifecycle. Single effect: open => start, close/unmount => stop+clear.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setCameraError(null);
    setIsStarting(true);

    const init = async () => {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import("html5-qrcode");
        if (cancelled) return;
        // 2026-06-08 iOS scan-fail fix (hotfix 2026-06-08 13:54 AZ).
        //
        // html5-qrcode's start() API has a strict shape contract:
        //
        //   start(cameraIdOrConfig, configuration, success, error)
        //
        // cameraIdOrConfig is either a string device id OR a SINGLE-KEY
        // MediaTrackConstraints object (just `{facingMode}` or just
        // `{deviceId}`). Passing 4 keys throws "cameraIdOrConfig object
        // should have exactly 1 key" the moment the camera tries to
        // start. Additional constraints (focusMode, width, height) go
        // into the SECOND argument under `videoConstraints`, which the
        // library forwards into getUserMedia.
        //
        // Three behavior changes preserved from the original fix:
        //   1) Code 128 only. QR_CODE removed.
        //   2) experimentalFeatures.useBarCodeDetectorIfSupported = true
        //      for the native iOS BarcodeDetector path.
        //   3) Continuous autofocus + 1920x1080 ideal + fps 25 in
        //      videoConstraints inside the configuration arg (not the
        //      camera selector arg).
        // B18: GS1 DataMatrix too, the 2D code on manufacturers' boxes (UDI). html5-qrcode decodes it in this same library,
        // both through ZXing and the browser's own BarcodeDetector; no new library.
        const scanner = new Html5Qrcode(SCANNER_ELEMENT_ID, {
          formatsToSupport: [Html5QrcodeSupportedFormats.CODE_128, Html5QrcodeSupportedFormats.DATA_MATRIX],
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          verbose: false,
        } as any);
        scannerRef.current = scanner;
        await scanner.start(
          { facingMode: "environment" },
          {
            fps: 25,
            qrbox: { width: 280, height: 140 },
            aspectRatio: 4 / 3,
            videoConstraints: {
              facingMode: "environment",
              focusMode: "continuous",
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
          } as any,
          (decoded: string) => { void handleScan(decoded); },
          () => {} // ignore per-frame decode failures
        );
        if (cancelled) {
          // Closed while starting. The cleanup already cleared scannerRef; leave it alone so a reopen's scanner stays.
          stopScannerQuietly(scanner);
          return;
        }
        setIsStarting(false);
      } catch (e: any) {
        setIsStarting(false);
        setCameraError(e?.message || String(e));
      }
    };
    init();

    return () => {
      cancelled = true;
      const s = scannerRef.current;
      scannerRef.current = null;
      stopScannerQuietly(s);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Decode a still image captured via the native iOS camera input.
  // Stops the live scanner first to release getUserMedia, runs
  // Html5Qrcode.scanFile on a hidden DOM container, then restarts
  // the live scanner. Result goes through the same handleScan()
  // pipeline as a live decode.
  const handleCapturedFile = useCallback(async (file: File) => {
    setIsDecodingCapture(true);
    const now = Date.now();
    // Stop the live scanner BEFORE scanFile to free the camera and
    // avoid getUserMedia contention on iOS.
    const live = scannerRef.current;
    let wasRunning = false;
    if (live && typeof live.stop === "function") {
      try {
        await live.stop();
        wasRunning = true;
      } catch { /* may already be stopped */ }
    }
    try {
      const { Html5Qrcode } = await import("html5-qrcode");
      // scanFile needs its own DOM container to render the decoded
      // image (the showImage flag controls visibility; pass false so
      // we don't paint it on top of the live viewport).
      const fileScanner = new Html5Qrcode(FILE_SCAN_ELEMENT_ID);
      const decoded = await fileScanner.scanFile(file, false);
      await handleScan(decoded);
    } catch (e: any) {
      // scanFile rejects with a string error on no-decode. Surface
      // it as a result card so the tech sees what happened.
      setResults((prev) => [
        {
          id: `capture-err-${now}`,
          status: "error",
          itemName: null,
          barcodeValue: "",
          qtyBefore: null,
          qtyAfter: null,
          needsReorder: false,
          message: typeof e === "string"
            ? `Could not decode the photo: ${e}. Try again with better lighting or use the typed input above.`
            : `Could not decode the photo. Try again with better lighting or use the typed input above.`,
          scanEventId: null,
          at: now,
        },
        ...prev,
      ]);
    } finally {
      setIsDecodingCapture(false);
      // Restart the live scanner so the camera preview comes back
      // for the next attempt. Mirrors the init() effect's config.
      if (wasRunning && scannerRef.current) {
        try {
          const { Html5QrcodeSupportedFormats } = await import("html5-qrcode");
          await scannerRef.current.start(
            { facingMode: "environment" },
            {
              fps: 25,
              qrbox: { width: 280, height: 140 },
              aspectRatio: 4 / 3,
              videoConstraints: {
                facingMode: "environment",
                focusMode: "continuous",
                width: { ideal: 1920 },
                height: { ideal: 1080 },
              },
              formatsToSupport: [Html5QrcodeSupportedFormats.CODE_128, Html5QrcodeSupportedFormats.DATA_MATRIX],
            } as any,
            (decoded: string) => { void handleScan(decoded); },
            () => {}
          );
        } catch { /* swallow; user can close + reopen if camera doesn't come back */ }
      }
    }
  }, [handleScan]);

  // Pick an item to bind the unknown barcode to.
  const bindToItem = async (item: InventoryLite) => {
    if (!unknownBarcode) return;
    try {
      const res = await fetch(`${apiBase}/api/inventory/${item.id}`, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ ...item, barcode_value: unknownBarcode }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({
          title: "Could not bind barcode",
          description: err.error || `HTTP ${res.status}`,
          variant: "destructive",
        });
        return;
      }
      toast({
        title: `Bound ${unknownBarcode} to ${item.item_name}`,
        description: "Scan again to record the decrement.",
      });
      setUnknownBarcode(null);
      setBindQuery("");
      // Reset the cooldown so the user can immediately re-scan the same value.
      lastScanRef.current = { value: "", at: 0 };
      onScanComplete?.();
    } catch (e: any) {
      toast({ title: "Could not bind barcode", description: e?.message || "Network error", variant: "destructive" });
    }
  };

  // B18: attach a scanned GTIN to the item the person chose. Item setup, so the server needs inventory edit for it.
  const attachGtin = async (item: InventoryLite) => {
    const gtin = unknownGs1?.gtin;
    if (!gtin) return;
    if (!activeLabId) { toast({ title: "Could not attach the GTIN", description: "Choose a location first.", variant: "destructive" }); return; }
    try {
      const res = await fetch(`${apiBase}/api/labs/${activeLabId}/inventory/${item.id}/gtin`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ gtin }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast({ title: "Could not attach the GTIN", description: err.error || `HTTP ${res.status}`, variant: "destructive" });
        return;
      }
      toast({ title: `GTIN ${gtin} attached to ${item.item_name}`, description: "Scan again to record the action." });
      setUnknownGs1(null);
      setUnknownBarcode(null);
      setBindQuery("");
      lastScanRef.current = { value: "", at: 0 };
      onScanComplete?.();
    } catch (e: any) {
      toast({ title: "Could not attach the GTIN", description: e?.message || "Network error", variant: "destructive" });
    }
  };

  const filteredBindCandidates = (() => {
    if (!unknownBarcode) return [] as InventoryLite[];
    const q = bindQuery.trim().toLowerCase();
    const pool = unknownGs1
      ? inventory.filter((it) => !it.gtin)
      : inventory.filter((it) => !it.barcode_value || it.barcode_value.trim() === "");
    if (!q) return pool.slice(0, 20);
    return pool
      .filter((it) =>
        (it.item_name || "").toLowerCase().includes(q) ||
        (it.catalog_number || "").toLowerCase().includes(q) ||
        (it.vendor || "").toLowerCase().includes(q) ||
        (it.storage_location || "").toLowerCase().includes(q)
      )
      .slice(0, 20);
  })();

  const close = () => {
    setResults([]);
    setUnknownBarcode(null);
    setUnknownGs1(null);
    setBindQuery("");
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) close(); }}>
      {/* Full-screen on mobile (< 768px); centered modal on >= sm. */}
      <DialogContent className="p-0 sm:max-w-2xl w-screen h-[100dvh] sm:h-auto sm:max-h-[90vh] flex flex-col overflow-hidden">
        <DialogHeader className="px-4 pt-4 pb-2 border-b">
          <DialogTitle className="flex items-center gap-2">
            <Camera size={18} style={{ color: "#01696F" }} />
            {mode === "bind" ? "Scan a barcode to bind" : "Scan to update inventory"}
          </DialogTitle>
        </DialogHeader>

        {/* Action picker — only in scan mode */}
        {mode === "scan" && (
          <div className="px-4 py-2 border-b flex items-center gap-2 flex-wrap">
            <Label className="text-xs uppercase tracking-wider text-muted-foreground">Action</Label>
            <Select value={action} onValueChange={(v) => setAction(v as ScanAction)}>
              <SelectTrigger className="h-8 w-44" data-testid="scan-action-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="decrement">Decrement (-1)</SelectItem>
                <SelectItem value="increment">Increment (+1)</SelectItem>
                <SelectItem value="lookup_only">Lookup only (no change)</SelectItem>
              </SelectContent>
            </Select>
            <div className="ml-auto text-xs text-muted-foreground">
              {results.length === 0 ? "Aim at a label or a manufacturer's 2D code, or type below" : `${results.length} scan${results.length === 1 ? "" : "s"} this session`}
            </div>
          </div>
        )}

        {/* 2026-06-08: typed-fallback input. iOS Safari runs the slower
            ZXing JS decoder (no native BarcodeDetector) so the camera
            sometimes refuses to decode a clearly-aimed label. Typing
            the VLS code routes through the same handleScan() flow so
            the action picker, bind panel, and result cards stay in
            sync regardless of input source. */}
        <form
          className="px-4 py-2 border-b flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = typedBarcode.trim();
            if (!v) return;
            void handleScan(v);
            setTypedBarcode("");
          }}
        >
          <Input
            type="text"
            inputMode="text"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Type or scan a barcode (e.g. VLS-90008332) and press enter"
            value={typedBarcode}
            onChange={(e) => setTypedBarcode(e.target.value)}
            onKeyDown={(e) => { insertGsOnCtrlBracket(e, setTypedBarcode); }}
            className="h-9 flex-1 font-mono text-sm"
            data-testid="scan-typed-input"
          />
          <Button
            type="submit"
            size="sm"
            disabled={!typedBarcode.trim()}
            style={{ backgroundColor: "#01696F" }}
            className="text-white shrink-0"
            data-testid="scan-typed-submit"
          >
            Submit
          </Button>
        </form>

        {/* Camera viewport: fixed 4:3 box.
            2026-06-08 (hotfix 15:10 AZ): hidden during bind mode so
            the bind panel header + item list fit on iPhone viewport.
            The camera is paused anyway when unknownBarcode is set
            (pausedRef.current=true gates handleScan); rendering its
            empty gray box was just wasting ~290px of vertical space
            and pushing the modal past 100dvh. The SCANNER_ELEMENT_ID
            div stays mounted but display:none so html5-qrcode's
            attached video/canvas elements don't get torn down. */}
        <div className={"relative bg-black flex-shrink-0 " + (unknownBarcode ? "hidden" : "")}>
          <div id={SCANNER_ELEMENT_ID} className="w-full" style={{ aspectRatio: "4 / 3" }} />
          {/* Hidden DOM container used by html5-qrcode's scanFile() for
              the native-camera-capture path. Never visually rendered. */}
          <div id={FILE_SCAN_ELEMENT_ID} className="hidden" />
          {isStarting && !cameraError && (
            <div className="absolute inset-0 flex items-center justify-center text-white text-sm">
              Starting camera...
            </div>
          )}
          {cameraError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-white text-sm p-4 text-center">
              <AlertCircle size={28} className="mb-2" />
              <div>Camera unavailable: {cameraError}</div>
              <div className="text-xs opacity-70 mt-1">Check the site has camera permission for this browser.</div>
            </div>
          )}
        </div>

        {/* 2026-06-08: "Tap to capture" native-camera fallback. On iOS,
            html5-qrcode's continuous decode loop on the live video
            stream is unreliable because Safari runs the slow ZXing JS
            decoder. The native iPhone camera app uses AVFoundation
            with hardware-accelerated barcode detection; we can get
            close by delegating capture to that app via
            <input capture="environment">. ZXing decodes a sharp still
            image reliably; the failure mode was only the streaming
            loop. Same handleScan() pipeline as a live decode.
            2026-06-08 (hotfix 15:10 AZ): hidden during bind mode for
            the same viewport-height reason as the camera viewport. */}
        {!unknownBarcode && (
          <div className="px-4 py-2 border-b">
            <input
              ref={captureInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              data-testid="scan-capture-input"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                await handleCapturedFile(file);
                // Reset so the same image can be re-picked if needed
                if (captureInputRef.current) captureInputRef.current.value = "";
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="w-full"
              disabled={isDecodingCapture}
              onClick={() => captureInputRef.current?.click()}
              data-testid="scan-capture-button"
            >
              <ImagePlus size={14} className="mr-1.5" />
              {isDecodingCapture ? "Decoding photo..." : "Tap to capture (use iPhone camera)"}
            </Button>
          </div>
        )}

        {/* Unknown barcode bind panel takes over the result stack area when active. */}
        {unknownBarcode ? (
          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3 bg-amber-50 dark:bg-amber-950/30">
            <div className="flex items-start gap-2">
              <Tag size={18} className="text-amber-700 mt-0.5" />
              {unknownGs1 ? (
                <div className="text-sm" data-testid="scan-unknown-gtin">
                  <div className="font-semibold">No item has GTIN <span className="font-mono">{unknownGs1.gtin}</span></div>
                  <div className="text-muted-foreground">
                    {describeGs1(unknownGs1)}.{" "}
                    {canEditItems
                      ? "Choose the item this product is and its GTIN is saved, so the next scan finds it. Or add it as a new item."
                      : "A person who edits inventory can attach this GTIN to its item."}
                  </div>
                </div>
              ) : (
                <div className="text-sm">
                  <div className="font-semibold">Unknown barcode: <span className="font-mono">{unknownBarcode}</span></div>
                  <div className="text-muted-foreground">Pick the inventory item this barcode belongs to. The item will be bound and you can re-scan to record the action.</div>
                </div>
              )}
            </div>
            {(!unknownGs1 || canEditItems) && (
              <>
                <Input
                  placeholder="Search item name, catalog, vendor, location"
                  value={bindQuery}
                  onChange={(e) => setBindQuery(e.target.value)}
                  data-testid="scan-bind-search"
                  autoFocus
                />
                <div className="border rounded divide-y bg-white dark:bg-background">
                  {filteredBindCandidates.length === 0 ? (
                    <div className="p-3 text-sm text-muted-foreground">
                      {unknownGs1
                        ? "No item without a GTIN matches. (An item that already has a GTIN is changed on its edit form.)"
                        : "No unbound items match. (Items that already have a barcode are hidden here.)"}
                    </div>
                  ) : (
                    filteredBindCandidates.map((it) => (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => (unknownGs1 ? attachGtin(it) : bindToItem(it))}
                        className="w-full text-left p-2 hover:bg-muted flex items-center justify-between gap-3"
                        data-testid={`scan-bind-choose-${it.id}`}
                      >
                        <div>
                          <div className="font-medium">{it.item_name}</div>
                          <div className="text-xs text-muted-foreground">
                            {[it.vendor, it.catalog_number, it.storage_location].filter(Boolean).join(" · ") || "no metadata"}
                          </div>
                        </div>
                        <span className="text-xs text-teal-700 dark:text-teal-300">{unknownGs1 ? "Attach GTIN" : "Bind"}</span>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
            <div className="flex gap-2 justify-end flex-wrap">
              {unknownGs1?.gtin && canEditItems && onCreateFromScan && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const scan = { gtin: unknownGs1.gtin!, lot: unknownGs1.lot, expiry: unknownGs1.expiry };
                    close();
                    onCreateFromScan(scan);
                  }}
                  data-testid="scan-add-item-from-gtin"
                >
                  <Plus size={14} className="mr-1" /> Add as a new item
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => { setUnknownBarcode(null); setUnknownGs1(null); setBindQuery(""); }}>
                <X size={14} className="mr-1" /> {unknownGs1 ? "Cancel" : "Cancel bind"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
            {results.length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-6">
                Scan results will appear here. Newest scan on top.
              </div>
            ) : (
              results.map((r) => (
                <div
                  key={r.id}
                  className={
                    "border rounded p-3 flex items-start gap-3 " +
                    (r.status === "reorder" ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30"
                      : r.status === "unknown" ? "border-red-300 bg-red-50 dark:bg-red-950/30"
                      : r.status === "error" ? "border-red-400 bg-red-50 dark:bg-red-950/30"
                      : "border-green-300 bg-green-50 dark:bg-green-950/30")
                  }
                  data-testid="scan-result-card"
                >
                  <div className="mt-0.5">
                    {r.status === "ok" || r.status === "reorder" ? <Check size={16} className="text-green-700" /> : <AlertCircle size={16} className="text-red-700" />}
                  </div>
                  <div className="text-sm flex-1">
                    <div className="font-medium">
                      {r.itemName ?? "Unknown barcode"}
                    </div>
                    <div className="font-mono text-xs text-muted-foreground">{r.barcodeValue}</div>
                    {r.qtyBefore != null && r.qtyAfter != null && (
                      <div className="mt-1">
                        Qty: <span className="font-mono">{r.qtyBefore}</span> &rarr; <span className="font-mono font-bold">{r.qtyAfter}</span>
                      </div>
                    )}
                    {r.message && <div className="mt-1 text-xs">{r.message}</div>}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        <div className="px-4 py-2 border-t flex justify-end">
          <Button size="sm" variant="outline" onClick={close}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
