"use client";

import { useRouter } from "next/navigation";
import { AlertCircle, Check, PenLine, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { startScan } from "@/lib/scan/store";
import { clearRun, playRun, versionRich, type HumanizerRun, type Version } from "@/lib/scan/humanizer-run";
import { Elapsed, VersionList } from "./humanize-panel";

/** What the fact check found in the selected version. "No changes found" shows only after the full check. */
function FactCheck({ version }: { version: Version }) {
  const issues = version.issues ?? [];
  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-sand/60 px-3 py-2.5 text-[13px] leading-5" data-testid="natural-check" role="status">
      {issues.length ? (
        <>
          <span className="flex items-center gap-2 font-medium text-red-500">
            <AlertCircle className="size-4 shrink-0" strokeWidth={2} aria-hidden />
            Check these against your text
          </span>
          <ul className="list-disc pl-6 text-ink">
            {issues.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      ) : version.checked ? (
        <span className="flex items-center gap-2 text-ink">
          <Check className="size-4 shrink-0 text-human-700" strokeWidth={2.5} aria-hidden />
          The fact check found no changes. Read it once yourself: the check can miss one.
        </span>
      ) : null}
      {version.checked ? null : (
        <span className="text-ink">Only the numbers were checked, because the language model did not answer. Compare names and claims with your text.</span>
      )}
    </div>
  );
}

/** Natural rewrite: the wait, then up to 3 versions with their fact check. No score is shown: ours do not predict Pangram here. */
export function NaturalPanel({ run }: { run: HumanizerRun }) {
  const router = useRouter();
  const selected = run.versions[run.cursor];

  const scanSelected = () => {
    const { text, format } = versionRich(run, run.cursor);
    const title = text.trim().split(/\s+/).slice(0, 6).join(" ");
    clearRun();
    void startScan({ text, format, kind: "humanizer", title, parentId: run.scanId });
    router.push("/scan");
  };

  return (
    <section data-testid="natural-panel" aria-label="Natural rewrite" className="min-w-0 overflow-hidden rounded-xl border border-line bg-white">
      <div className="flex items-center gap-2 border-b border-line bg-sand px-4 py-2.5">
        <PenLine className="size-4 shrink-0 text-ink" strokeWidth={1.75} aria-hidden />
        <span className="text-[14px] font-semibold text-ink">Natural rewrite</span>
      </div>
      <div className="flex flex-col gap-4 px-4 py-4">
        {run.status === "running" ? (
          <p className="flex items-center gap-2.5 text-[13px] leading-5 text-ink" aria-live="polite">
            <Spinner className="size-5 shrink-0 text-ai-500" />
            <span className="flex-1">Writing several versions and checking their facts. The first one after a quiet period can take a few minutes.</span>
            {run.stepStartedAt ? <Elapsed since={run.stepStartedAt} /> : null}
          </p>
        ) : null}

        {run.status === "error" ? (
          <>
            <p className="text-[13px] leading-5 text-red-500" aria-live="polite">
              The rewrite did not finish. {run.error?.message}
            </p>
            <Button variant="dark" size="sm" className="self-start" onClick={playRun} icon={<RotateCcw className="size-3.5" strokeWidth={2} aria-hidden />}>
              Try again
            </Button>
          </>
        ) : null}

        {run.status === "done" ? (
          <>
            {run.cursor > 0 ? <FactCheck version={selected} /> : null}
            <VersionList run={run} />
            <p className="text-[12px] leading-4 text-muted">
              These versions pass some AI detectors, but Pangram and others may still flag them. Only a check on the detector itself settles it.
            </p>
          </>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {run.status === "done" ? (
            <Button data-testid="natural-scan-version" variant="dark" size="md" onClick={scanSelected} disabled={run.cursor === 0} arrow>
              Scan this version
            </Button>
          ) : null}
          <Button variant="ghost" size="md" onClick={clearRun} icon={<X className="size-4" strokeWidth={1.75} aria-hidden />}>
            {run.status === "running" ? "Cancel" : "Close"}
          </Button>
        </div>
      </div>
    </section>
  );
}
