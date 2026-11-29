import { useEffect, useRef, useState } from "react";
import { matchesWakePhrase } from "../logic/doo/wakePhrase";

export type WakeStatus = "off" | "loading" | "listening" | "error";

type Options = {
  enabled: boolean; // is "always listening" switched on?
  paused: boolean; // true while Doo is talking or a conversation is already running
  onHeard: (text: string) => void; // every phrase that was transcribed (for debugging)
  onWake: () => void; // "Hey Doo" detected
};

// Tuning knobs
const TICK_MS = 50;
const MIN_THRESHOLD = 0.015; // quietest volume that counts as speech
const NOISE_MULTIPLIER = 3; // speech must be this much louder than background noise
const MIN_SPEECH_MS = 250;
const SILENCE_MS = 700; // pause that ends a phrase
const MAX_SEGMENT_MS = 8000; // longest phrase checked
const IDLE_RESTART_MS = 3000; // restarts the recorder if nothing was said
const MAX_QUEUE = 2; // skip new phrases while the model is still busy

export function useWakeWord({ enabled, paused, onHeard, onWake }: Options) {
  const [modelReady, setModelReady] = useState(false);
  const [micReady, setMicReady] = useState(false);
  const [error, setError] = useState(false);
  const [progress, setProgress] = useState(0);

  const workerRef = useRef<Worker | null>(null);
  const pendingRef = useRef(new Map<number, (text: string) => void>());
  const nextIdRef = useRef(1);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const decodeCtxRef = useRef<AudioContext | null>(null);
  const noiseRef = useRef(0.008);

  // always call the latest callbacks
  const callbacksRef = useRef({ onHeard, onWake });
  useEffect(() => {
    callbacksRef.current = { onHeard, onWake };
  });

  // load the speech model in a background worker
  useEffect(() => {
    if (!enabled) return;

    setError(false);
    setProgress(0);
    const worker = new Worker(new URL("../logic/doo/wakeWorker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;
    const pending = pendingRef.current;

    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
      if (msg.type === "progress") {
        setProgress(Math.round(msg.progress));
      } else if (msg.type === "ready") {
        setModelReady(true);
      } else if (msg.type === "error") {
        console.warn("Wake word model failed to load:", msg.error);
        setError(true);
      } else if (msg.type === "result") {
        pending.get(msg.id)?.(msg.text ?? "");
        pending.delete(msg.id);
      }
    };
    worker.onerror = (e) => {
      console.warn("Wake word worker error:", e.message);
      setError(true);
    };
    worker.postMessage({ type: "load" });

    return () => {
      worker.terminate();
      workerRef.current = null;
      pending.forEach((resolve) => resolve(""));
      pending.clear();
      void decodeCtxRef.current?.close();
      decodeCtxRef.current = null;
      setModelReady(false);
    };
  }, [enabled]);

  // keep the microphone open while it's switched on
  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    noiseRef.current = 0.008;

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const ctx = new AudioContext();
        await ctx.resume();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);

        streamRef.current = stream;
        audioCtxRef.current = ctx;
        analyserRef.current = analyser;
        setMicReady(true);
      } catch (err) {
        console.warn("Wake word could not open the microphone:", err);
        if (!cancelled) setError(true);
      }
    })();

    return () => {
      cancelled = true;
      setMicReady(false);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      void audioCtxRef.current?.close();
      audioCtxRef.current = null;
      analyserRef.current = null;
    };
  }, [enabled]);

  // cut the audio into short phrases and check each one
  useEffect(() => {
    if (!enabled || !modelReady || !micReady || paused) return;

    const stream = streamRef.current;
    const analyser = analyserRef.current;
    const worker = workerRef.current;
    if (!stream || !analyser || !worker) return;

    let stopped = false;
    let recorder: MediaRecorder | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    const samples = new Float32Array(analyser.fftSize);

    const handleSegment = async (blob: Blob) => {
      if (pendingRef.current.size >= MAX_QUEUE) return; // if the model still busy skipppp
      try {
        if (!decodeCtxRef.current) {
          decodeCtxRef.current = new AudioContext({ sampleRate: 16000 });
        }
        // The speech model wants 16 kHz audio decoding resamples it 
        const decoded = await decodeCtxRef.current.decodeAudioData(await blob.arrayBuffer());
        const audio = new Float32Array(decoded.getChannelData(0));

        const id = nextIdRef.current++;
        const text = await new Promise<string>((resolve) => {
          pendingRef.current.set(id, resolve);
          worker.postMessage({ type: "transcribe", id, audio }, [audio.buffer]);
        });

        const heard = text.trim();
        if (!heard) return;
        callbacksRef.current.onHeard(heard);
        if (matchesWakePhrase(heard)) callbacksRef.current.onWake();
      } catch (err) {
        console.warn("Wake word check failed:", err);
      }
    };

    const startSegment = () => {
      if (stopped) return;

      const chunks: Blob[] = [];
      const rec = new MediaRecorder(stream);
      recorder = rec;
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.start();

      const startedAt = performance.now();
      let lastTick = startedAt;
      let lastLoudAt = startedAt;
      let speechMs = 0;
      let heardSpeech = false;

      const end = (keep: boolean) => {
        if (timer) clearInterval(timer);
        timer = null;
        if (rec.state === "inactive") return;
        rec.onstop = () => {
          if (keep) void handleSegment(new Blob(chunks, { type: rec.mimeType || "audio/webm" }));
        };
        rec.stop();
        startSegment(); // straight back to listening for the next phrase
      };

      timer = setInterval(() => {
        const now = performance.now();
        const dt = now - lastTick;
        lastTick = now;

        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
        const level = Math.sqrt(sum / samples.length);

        const threshold = Math.max(MIN_THRESHOLD, noiseRef.current * NOISE_MULTIPLIER);
        const loud = level > threshold;
        if (!loud) noiseRef.current = noiseRef.current * 0.95 + level * 0.05;

        if (loud) {
          lastLoudAt = now;
          speechMs += dt;
          if (speechMs >= MIN_SPEECH_MS) heardSpeech = true;
        } else if (!heardSpeech && now - lastLoudAt > 400) {
          speechMs = 0; // a click or cough not speech
        }

        if (heardSpeech && (now - lastLoudAt > SILENCE_MS || now - startedAt > MAX_SEGMENT_MS)) {
          end(true);
        } else if (!heardSpeech && now - startedAt > IDLE_RESTART_MS) {
          end(false);
        }
      }, TICK_MS);
    };

    const startDelay = setTimeout(startSegment, 400);

    return () => {
      stopped = true;
      clearTimeout(startDelay);
      if (timer) clearInterval(timer);
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.stop();
      }
    };
  }, [enabled, modelReady, micReady, paused]);

  const status: WakeStatus = !enabled
    ? "off"
    : error
      ? "error"
      : modelReady && micReady
        ? "listening"
        : "loading";

  return { status, progress };
}