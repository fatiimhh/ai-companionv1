import { pipeline } from "@huggingface/transformers";



const MODEL = "Xenova/whisper-tiny.en";

type Transcriber = (audio: Float32Array) => Promise<{ text: string } | { text: string }[]>;

// to avoid TypeScript errors about the pipeline function not being callable
const createPipeline = pipeline as unknown as (
  task: string,
  model: string,
  options?: object
) => Promise<Transcriber>;

let transcriber: Transcriber | null = null;

async function load(): Promise<Transcriber> {
  if (transcriber) return transcriber;
  transcriber = await createPipeline("automatic-speech-recognition", MODEL, {
    progress_callback: (p: { status?: string; progress?: number }) => {
      if (p.status === "progress" && typeof p.progress === "number") {
        self.postMessage({ type: "progress", progress: p.progress });
      }
    },
  });
  return transcriber;
}

self.onmessage = async (event: MessageEvent) => {
  const msg = event.data;

  if (msg.type === "load") {
    try {
      await load();
      self.postMessage({ type: "ready" });
    } catch (err) {
      self.postMessage({ type: "error", error: String(err) });
    }
  } else if (msg.type === "transcribe") {
    try {
      const run = await load();
      const out = await run(msg.audio as Float32Array);
      const text = Array.isArray(out) ? out.map((o) => o.text).join(" ") : out.text;
      self.postMessage({ type: "result", id: msg.id, text });
    } catch (err) {
      self.postMessage({ type: "result", id: msg.id, text: "", error: String(err) });
    }
  }
};