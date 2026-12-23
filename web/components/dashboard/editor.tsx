"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChevronsLeft, ChevronsRight, Copy, Undo2, Redo2, Play, Radio, Upload, Loader2, SpellCheck } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { useToast } from "@/components/ui/toast";
import { HANDOFF_KEY } from "@/components/scan/source-tabs";
import { cn } from "@/lib/cn";
import { api } from "@/lib/dashboard/client";
import { countWords, fmtNum } from "@/lib/dashboard/format";
import { availability, runScan, type Availability, type RunProgress } from "@/lib/dashboard/scans";
import { MAX_TEXT_CHARS, type FeatureKey } from "@/lib/dashboard/types";
import { RichEditor, type RichEditorHandle } from "@/components/rich/rich-editor";
import { cleanFormat, toHtml, toPlain, type Rich } from "@/lib/rich/format";
import { copyRich } from "@/lib/rich/html";
import { extract, errorMessage, richOf } from "@/lib/scan/engine";
import { useDashboard } from "./context";
import { ScanPanel } from "./scan-panel";

const MIN_CHARS = 250;
const DRAFT_KEY = "litmus:dashboard-draft";

function ToolbarBtn({ label, onClick, disabled, children }: { label: string; onClick?: () => void; disabled?: boolean; children: React.ReactNode }) {
  const btn = (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={cn("flex items-center rounded-lg p-2 text-ink transition-colors focus-ring", disabled ? "cursor-not-allowed opacity-40" : "hover:bg-black/5")}
    >
      {children}
    </button>
  );
  return <div className="py-1">{btn}</div>;
}

export function NewScanEditor() {
  const router = useRouter();
  const { toast } = useToast();
  const { docTitle, setDocTitle, refresh } = useDashboard();
  const [doc, setDoc] = useState<Rich>({ text: "" });
  const { text, format } = doc;
  const [selected, setSelected] = useState<FeatureKey[]>(["ai"]);
  const [available, setAvailable] = useState<Availability | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<Partial<Record<FeatureKey, RunProgress>>>({});
  const [error, setError] = useState<string | null>(null);
  const [batchLabel, setBatchLabel] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [uploading, setUploading] = useState(false);
  const ta = useRef<RichEditorHandle>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const [hist, setHist] = useState({ canUndo: false, canRedo: false });

  // Restore the draft or a hand-off from sessionStorage once on mount (external store, client only).
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    void availability().then(setAvailable);
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw) as { text?: string; format?: unknown; title?: string };
        if (d.text) setDoc({ text: d.text, format: cleanFormat(d.text, d.format) });
        if (d.title) setDocTitle(d.title);
        return;
      }
      // Text handed over by another page (for example the result view).
      const h = sessionStorage.getItem(HANDOFF_KEY);
      if (h) {
        const o = JSON.parse(h) as { text?: string; from?: string };
        if (o.text && o.from === "dashboard-new") {
          setDoc({ text: o.text });
          sessionStorage.removeItem(HANDOFF_KEY);
        }
      }
    } catch {
      /* ignore */
    }
  }, [setDocTitle]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ text, format, title: docTitle }));
    } catch {
      /* ignore */
    }
  }, [text, format, docTitle]);

  const chars = text.length;
  const words = countWords(text);
  const toggle = (k: FeatureKey) => setSelected((s) => (s.includes(k) ? s.filter((x) => x !== k) : [...s, k]));

  const loadFiles = async (files: File[]) => {
    if (!files.length) return;
    setError(null);
    setUploading(true);
    try {
      if (files.length === 1) {
        const r = await extract(files[0]);
        setDoc(richOf(r));
        if (!docTitle) setDocTitle(files[0].name.replace(/\.[^.]+$/, ""));
        toast({ kind: "success", message: `Loaded ${files[0].name} (${fmtNum(r.words)} words).` });
        return;
      }
      // Several files: one stored scan for each file.
      const sel = selected.length ? selected : (["ai"] as FeatureKey[]);
      let done = 0;
      const failed: string[] = [];
      setScanning(true);
      for (const [i, f] of files.entries()) {
        setBatchLabel(`File ${i + 1} of ${files.length}`);
        try {
          const r = await extract(f);
          if (r.text.trim().length < MIN_CHARS) throw new Error("Fewer than 250 characters.");
          if (r.text.length > MAX_TEXT_CHARS) throw new Error(`More than ${fmtNum(MAX_TEXT_CHARS)} characters.`);
          const file = richOf(r);
          const result = await runScan(file.text, sel);
          await api.saveScan({ title: f.name.replace(/\.[^.]+$/, ""), ...file, selected: sel, result });
          done++;
        } catch (e) {
          failed.push(`${f.name}: ${errorMessage(e)}`);
        }
      }
      setScanning(false);
      setBatchLabel(null);
      await refresh();
      if (failed.length) setError(`${failed.length} of ${files.length} files were not scanned. ${failed.join(" ")}`);
      if (done) {
        toast({ kind: "success", message: `${done} of ${files.length} files scanned and saved.` });
        if (!failed.length) router.push("/dashboard/scans");
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setUploading(false);
      setScanning(false);
      setBatchLabel(null);
    }
  };

  const onScan = async () => {
    setError(null);
    if (!selected.length) return setError("Select at least one scan type.");
    if (text.trim().length < MIN_CHARS) return setError("Enter at least 250 characters to scan.");
    if (text.length > MAX_TEXT_CHARS) return setError(`The limit is ${fmtNum(MAX_TEXT_CHARS)} characters. This text has ${fmtNum(text.length)}.`);
    setScanning(true);
    setProgress({});
    try {
      const result = await runScan(text, selected, (p) => setProgress((s) => ({ ...s, [p.feature]: p })));
      const rec = await api.saveScan({ title: docTitle.trim() || "Untitled Document", text, format, selected, result });
      sessionStorage.removeItem(DRAFT_KEY);
      await refresh();
      router.push(`/dashboard/scans/${rec.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setProgress({});
      setScanning(false);
    }
  };

  const proofread = () => {
    try {
      sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({ text, from: "dashboard", at: Date.now() }));
    } catch {
      /* ignore */
    }
    router.push("/grammar-check/editor");
  };

  const short = chars < MIN_CHARS;
  const pill = "pointer-events-auto inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[14px] font-medium leading-5 transition-colors focus-ring";

  return (
    <div className="relative flex h-full min-h-0 max-sm:flex-col max-sm:overflow-y-auto sm:flex-row" data-testid="new-scan-editor">
      <section
        id="input-view-container"
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void loadFiles(Array.from(e.dataTransfer.files));
        }}
        className="relative z-20 flex min-h-[520px] min-w-0 flex-1 flex-col bg-white/60 sm:min-h-0 sm:border-r sm:border-gray-100"
      >
        <button
          type="button"
          aria-label={panelOpen ? "Collapse scan panel" : "Expand scan panel"}
          onClick={() => setPanelOpen((v) => !v)}
          className="absolute right-0 top-1/2 z-[70] hidden size-9 -translate-y-1/2 translate-x-1/2 items-center justify-center rounded-full bg-white text-gray-400 shadow-depth2 ring-1 ring-inset ring-black/5 hover:shadow-depth3 focus-ring sm:flex"
        >
          {panelOpen ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
        </button>

        <div className="relative min-h-0 flex-1 overflow-hidden">
          <div className="absolute inset-0 overflow-y-auto">
            <div
              onMouseDown={(e) => {
                if (e.target !== e.currentTarget) return;
                e.preventDefault();
                ta.current?.focus();
              }}
              className="mx-auto min-h-full w-full max-w-[740px] cursor-text px-6 pb-4 pt-8 lg:pt-12 xl:pt-16"
            >
              <RichEditor
                ref={ta}
                testId="document-editor"
                text={text}
                format={format}
                onChange={(v, h) => {
                  setDoc(v);
                  setHist(h);
                }}
                placeholder="Type here, or paste your text"
                spellCheck
                className="min-h-[260px]"
              />
            </div>
          </div>
        </div>

        <div className="relative shrink-0 px-6 pb-20 pt-2 sm:pb-[52px]">
          <div
            className={cn(
              "flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-lg border border-dashed px-4 py-6 transition-colors",
              drag ? "border-blue-400 bg-blue-75" : "border-blue-200 bg-blue-50",
            )}
            data-testid="drop-zone"
          >
            <span className="text-nowrap text-[14px] leading-5 text-ink">
              <span className="font-medium">Drag and drop</span> or
            </span>
            <button type="button" onClick={() => fileIn.current?.click()} disabled={uploading} className={cn(pill, "bg-blue-100 text-blue-600 ring-1 ring-inset ring-blue-100 hover:bg-blue-200")}>
              {uploading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} Upload files
            </button>
            <input
              ref={fileIn}
              type="file"
              multiple
              accept=".txt,.md,.pdf,.docx"
              className="hidden"
              data-testid="file-input"
              onChange={(e) => {
                void loadFiles(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <Link href="/live-detection" data-testid="scan-page-live-detection-button" className={cn(pill, "text-gray-500 ring-1 ring-inset ring-black/20 hover:bg-black/5")}>
              <Radio className="size-4 text-red-500" /> Live Detection
            </Link>
          </div>
        </div>

        <div className="pointer-events-none absolute bottom-[57px] left-1/2 z-50 hidden -translate-x-1/2 items-center gap-3 whitespace-nowrap rounded-full bg-white/80 px-2.5 py-1 backdrop-blur-sm sm:flex" data-testid="char-count">
          {short && <span className="text-[14px] font-medium leading-5 text-muted">Enter at least 250 characters to scan</span>}
          <span className="rounded-full bg-gray-50 px-3 py-1 text-[12px] leading-4 text-muted">{fmtNum(chars)} characters</span>
        </div>

        <div className="z-50 flex h-[45px] w-full shrink-0 items-center justify-between border-t border-gray-100 bg-gray-50/60 px-5 md:px-8">
          <div className="flex items-center">
            <ToolbarBtn
              label="Copy"
              disabled={!text}
              onClick={() => {
                void copyRich(toHtml(doc), toPlain(doc)).then(
                  () => toast({ kind: "success", message: "Text copied." }),
                  () => toast({ kind: "error", message: "Copy failed. Your browser blocked the clipboard." }),
                );
              }}
            >
              <Copy className="size-5" strokeWidth={1.5} />
            </ToolbarBtn>
            <span className="mx-1 hidden h-6 w-px self-center bg-gray-100 md:block" />
            <div className="hidden items-center md:flex">
              <ToolbarBtn label="Undo" onClick={() => ta.current?.undo()} disabled={!hist.canUndo}>
                <Undo2 className="size-5" strokeWidth={1.5} />
              </ToolbarBtn>
              <ToolbarBtn label="Redo" onClick={() => ta.current?.redo()} disabled={!hist.canRedo}>
                <Redo2 className="size-5" strokeWidth={1.5} />
              </ToolbarBtn>
            </div>
          </div>
          <div className="flex items-center">
            <button type="button" onClick={proofread} className="flex items-center gap-1 px-2 py-2 text-[14px] font-medium text-green-500 transition-colors hover:text-green-600 focus-ring">
              <SpellCheck className="size-5" strokeWidth={1.5} /> Proofread
            </button>
            <span className="mx-1 h-6 w-px bg-gray-100" />
            <div className="py-1">
              <Tooltip content="Watch your writing replay" width={200}>
                <Link href="/replay" aria-label="Watch your writing replay" className="flex rounded-lg p-2 text-ink hover:bg-black/5 focus-ring">
                  <Play className="size-5" strokeWidth={1.5} />
                </Link>
              </Tooltip>
            </div>
          </div>
        </div>
      </section>

      <aside className={cn("relative shrink-0 transition-[width] duration-300 ease-in-out max-sm:w-full sm:h-full", panelOpen ? "sm:w-[300px] md:w-[364px]" : "sm:w-0 sm:overflow-hidden")}>
        <div className="h-full min-h-[560px] w-full sm:min-h-0 md:w-[364px] sm:w-[300px]">
          <ScanPanel selected={selected} onToggle={toggle} available={available} words={words} scanning={scanning} progress={progress} error={error} onScan={() => void onScan()} batchLabel={batchLabel} />
        </div>
      </aside>

    </div>
  );
}
