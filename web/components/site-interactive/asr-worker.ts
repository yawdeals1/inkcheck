/// <reference lib="webworker" />
// Speech to text in the browser. Model: onnx-community/whisper-tiny.en (Apache-2.0),
// run by @huggingface/transformers (Apache-2.0). Audio never leaves this worker.
import { pipeline, env } from "@huggingface/transformers";

env.allowLocalModels = false;
// Inkcheck: onnxruntime-web's wasm (25.6 MiB) is over the Workers 25 MiB asset limit, so it loads from jsDelivr
// (the exact version transformers.js bundles). scripts/prune-assets.mjs removes the local copy after the build.
const ORT_VERSION = "1.31.0-dev.20260914-8d85527a0";
if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;

type Asr = (audio: Float32Array, opts?: Record<string, unknown>) => Promise<{ text: string } | { text: string }[]>;
let asr: Asr | null = null;
let loading: Promise<void> | null = null;

function load() {
  if (!loading) {
    const files = new Map<string, { loaded: number; total: number }>();
    loading = (async () => {
      const p = await pipeline("automatic-speech-recognition", "onnx-community/whisper-tiny.en", {
        device: "wasm",
        dtype: "q8",
        progress_callback: (e: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (e.status === "progress" && e.file && e.total) {
            files.set(e.file, { loaded: e.loaded || 0, total: e.total });
            let l = 0;
            let t = 0;
            files.forEach((v) => {
              l += v.loaded;
              t += v.total;
            });
            postMessage({ type: "progress", value: t ? l / t : 0 });
          }
        },
      });
      asr = p as unknown as Asr;
      postMessage({ type: "ready" });
    })().catch((err) => {
      loading = null;
      postMessage({ type: "error", message: String(err?.message || err) });
    });
  }
  return loading;
}

self.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === "load") {
    await load();
  } else if (m.type === "transcribe") {
    try {
      await load();
      if (!asr) throw new Error("The speech model did not load.");
      const out = await asr(m.audio as Float32Array, { return_timestamps: false });
      const text = Array.isArray(out) ? out.map((o) => o.text).join(" ") : out.text;
      postMessage({ type: "text", id: m.id, text });
    } catch (err) {
      postMessage({ type: "text", id: m.id, text: "", error: String((err as Error)?.message || err) });
    }
  }
};
