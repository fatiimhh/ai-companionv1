import { invoke } from "@tauri-apps/api/core";
import { mouth } from "./mouthLevel";
import { TTS, MAX_CHUNK_CHARS } from "./voice";

type Callbacks = { onStart?: () => void; onEnd?: () => void };
type Result = { ok: boolean; error?: string };

let audioCtx: AudioContext | null = null;
let currentSource: AudioBufferSourceNode | null = null;
let runId = 0;
let rafId = 0;

function getContext(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext();
  return audioCtx;
}

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g;
const LATIN = /[A-Za-z]/g;

function isMostlyArabic(text: string): boolean {
  const arabic = (text.match(ARABIC) ?? []).length;
  const latin = (text.match(LATIN) ?? []).length;
  return arabic > latin;
}

// long replies are split at sentence boundaries to fit the per-request limit
function splitIntoChunks(text: string): string[] {
  const sentences = text.match(/[^.!?؟۔…\n]+[.!?؟۔…]*\s*/g) ?? [text];
  const chunks: string[] = [];
  let current = "";

  const pushLongSentence = (sentence: string) => {
    let part = "";
    for (const word of sentence.split(/\s+/)) {
      if ((part + " " + word).trim().length > MAX_CHUNK_CHARS) {
        if (part) chunks.push(part.trim());
        part = word;
      } else {
        part = (part + " " + word).trim();
      }
    }
    if (part) chunks.push(part.trim());
  };

  for (const sentence of sentences) {
    if (sentence.length > MAX_CHUNK_CHARS) {
      if (current.trim()) {
        chunks.push(current.trim());
        current = "";
      }
      pushLongSentence(sentence);
    } else if ((current + sentence).length > MAX_CHUNK_CHARS) {
      chunks.push(current.trim());
      current = sentence;
    } else {
      current += sentence;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter((c) => c.length > 0);
}

async function fetchAudio(text: string, arabic: boolean): Promise<AudioBuffer> {
  const cfg = arabic ? TTS.arabic : TTS.english;
  const bytes = await invoke<ArrayBuffer>("groq_speak", {
    text,
    model: cfg.model,
    voice: cfg.voice,
  });
  return await getContext().decodeAudioData(bytes);
}

// Play the audio buffer and animate the mouth level based on the RMS of the signal
function playBuffer(buffer: AudioBuffer): Promise<void> {
  return new Promise((resolve) => {
    const ctx = getContext();
    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(ctx.destination);

    const samples = new Float32Array(analyser.fftSize);
    const tick = () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      const rms = Math.sqrt(sum / samples.length);
      mouth.level += (Math.min(1, rms * 5) - mouth.level) * 0.5;
      rafId = requestAnimationFrame(tick);
    };

    source.onended = () => {
      cancelAnimationFrame(rafId);
      mouth.level = 0;
      if (currentSource === source) currentSource = null;
      resolve();
    };

    currentSource = source;
    mouth.active = true;
    tick();
    source.start();
  });
}

export function stopNaturalSpeech() {
  runId += 1; // stop any in-progress speech
  cancelAnimationFrame(rafId);
  mouth.active = false;
  mouth.level = 0;
  if (currentSource) {
    try {
      currentSource.stop();
    } catch {
      // already stopped
    }
    currentSource = null;
  }
}



export async function speakNatural(text: string, cb: Callbacks = {}): Promise<Result> {
  if (!TTS.enabled) return { ok: false };
  if (!("__TAURI_INTERNALS__" in window)) return { ok: false };

  stopNaturalSpeech();
  const run = ++runId;

  // Browsers keep audio locked til interacted with the page once
  const ctx = getContext();
  if (ctx.state !== "running") {
    try {
      await ctx.resume();
    } catch {
      // handled below
    }
  }
  if (ctx.state !== "running") {
    return { ok: false, error: "audio is blocked until you click inside Doo once" };
  }

  const arabic = isMostlyArabic(text);
  const chunks = splitIntoChunks(text);
  if (chunks.length === 0) return { ok: true };

  // Request all pieces at once then play them in order as they arrive
  let lastError: string | undefined;
  const buffers = chunks.map((chunk) =>
    fetchAudio(chunk, arabic).catch((err) => {
      lastError = String(err);
      console.warn("Natural voice request failed:", err);
      return null;
    })
  );

  const first = await buffers[0];
  if (run !== runId) return { ok: true }; 
  if (!first) return { ok: false, error: lastError };

  cb.onStart?.();
  await playBuffer(first);

  for (let i = 1; i < buffers.length; i++) {
    if (run !== runId) return { ok: true };
    const next = await buffers[i];
    if (!next || run !== runId) break;
    await playBuffer(next);
  }

  if (run === runId) {
    mouth.active = false;
    cb.onEnd?.();
  }
  return { ok: true };
}


                     // for detecting emojis and splitting sentences

const EMOJI_PATTERN =
  /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D\u20E3]/gu;

const MIN_SENTENCE_CHARS = 20; // very short sentences are joined to the next one
const EARLY_CLAUSE_CHARS = 45; 

export type SpeechStream = {
  feed: (text: string) => void; // visible text as it arrives
  end: () => Promise<Result>; // no more text coming --- resolves when the speech is done
};

// Creates a speech stream that can be fed text as it arrives and will play it in order
export function createSpeechStream(cb: Callbacks = {}): SpeechStream {
  stopNaturalSpeech();
  const run = ++runId;

  let buffer = "";
  let isArabic: boolean | null = null;
  let ended = false;
  let queuedAny = false;
  let anyPlayed = false;
  let lastError: string | undefined;
  let wake: (() => void) | null = null;
  const queue: Promise<AudioBuffer | null>[] = [];

  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };

  const enqueue = (rawText: string) => {
    if (run !== runId) return;
    const text = rawText.replace(EMOJI_PATTERN, "").replace(/\s{2,}/g, " ").trim();
    if (!text) return;

    if (isArabic === null) isArabic = isMostlyArabic(text);
    const arabic = isArabic;
    queuedAny = true;

    for (const piece of splitIntoChunks(text)) {
      queue.push(
        fetchAudio(piece, arabic).catch((err) => {
          lastError = String(err);
          console.warn("Natural voice request failed:", err);
          return null;
        })
      );
    }
    notify();
  };

  // Cuts finished sentences off the front of the text so far
  const flush = (final: boolean) => {
    for (;;) {
      let cut = -1;

      const sentence = /[.!?؟۔…]+["')\]»]*\s+|\n+/g;
      let m: RegExpExecArray | null;
      while ((m = sentence.exec(buffer)) !== null) {
        const end = m.index + m[0].length;
        if (end >= MIN_SENTENCE_CHARS) {
          cut = end;
          break;
        }
      }

      // Nothing finished yet and the first words are long: start at a comma
      if (cut === -1 && !queuedAny && buffer.length >= EARLY_CLAUSE_CHARS) {
        const clause = /[,;:،؛]\s+/g;
        while ((m = clause.exec(buffer)) !== null) {
          const end = m.index + m[0].length;
          if (end >= MIN_SENTENCE_CHARS) {
            cut = end;
            break;
          }
        }
      }

      if (cut === -1) break;
      enqueue(buffer.slice(0, cut));
      buffer = buffer.slice(cut);
    }

    if (final && buffer.trim()) {
      enqueue(buffer);
      buffer = "";
    }
  };

  // The player: waits for audio to be ready plays it in order
  const done = (async (): Promise<Result> => {
    const ctx = getContext();
    let index = 0;

    for (;;) {
      if (run !== runId) return { ok: true }; // interrupted

      if (index < queue.length) {
        const audio = await queue[index];
        index += 1;
        if (run !== runId) return { ok: true };

        if (!audio) {

          if (!anyPlayed) return { ok: false, error: lastError }; 
          continue;
        }

                if (ctx.state !== "running") {
          try {
            await ctx.resume();
          } catch {
            // handled below
          }
        }
        if (ctx.state !== "running") {
          return { ok: false, error: "audio is blocked until you click inside Doo once" };
        }

        if (!anyPlayed) cb.onStart?.();
        anyPlayed = true;
        await playBuffer(audio);
      } else if (ended) {
        break;
      } else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    }

    if (run === runId) {
      mouth.active = false;
      if (anyPlayed) cb.onEnd?.();
    }
    return { ok: true };
  })();

  return {
    feed: (text: string) => {
      if (run !== runId || ended) return;
      buffer += text;
      flush(false);
    },
    end: () => {
      if (!ended) {
        ended = true;
        flush(true);
        notify();
      }
      return done;
    },
  };
}