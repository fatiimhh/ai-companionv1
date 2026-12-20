import { invoke } from "@tauri-apps/api/core";
import type { Reminder } from "./reminders";

const SHORTEST_MS = 3_000;
const LONGEST_MS = 24 * 3_600_000;
const DEFAULT_FOCUS_MS = 25 * 60_000;

const ONES: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

// "10", "ten", "a", "twenty five"... as a number
function parseNumber(words: string[]): number | null {
  if (words.length === 1) {
    const w = words[0];
    if (/^\d+(\.\d+)?$/.test(w)) return Number(w);
    if (w === "a" || w === "an") return 1;
    if (Object.hasOwn(ONES, w)) return ONES[w];
    if (Object.hasOwn(TENS, w)) return TENS[w];
    return null;
  }
  if (words.length === 2 && Object.hasOwn(TENS, words[0]) && Object.hasOwn(ONES, words[1])) {
    const ones = ONES[words[1]];
    if (ones >= 1 && ones <= 9) return TENS[words[0]] + ones;
  }
  return null;
}

function unitMs(token: string): number | null {
  if (/^(h|hr|hrs|hour|hours)$/.test(token)) return 3_600_000;
  if (/^(m|min|mins|minute|minutes)$/.test(token)) return 60_000;
  if (/^(s|sec|secs|second|seconds)$/.test(token)) return 1_000;
  return null;
}

// "10 minutes", "an hour and a half", "1 hour 30 minutes", "ninety seconds"...
export function parseDurationMs(text: string): number | null {
  const t = text
    .toLowerCase()
    .replace(/-/g, " ")
    .replace(/(\d)([a-z])/g, "$1 $2"); // "10min" -> "10 min"

  if (/\bhalf (an )?hour\b/.test(t)) return 30 * 60_000;
  if (/\bquarter (of )?(an )?hour\b/.test(t)) return 15 * 60_000;

  const andHalf = t.match(/\b(?:(\d+|an?|one|two|three|four|five|six)\s+)?hours? and a half\b/);
  if (andHalf) {
    const n = andHalf[1] ? (parseNumber([andHalf[1]]) ?? 1) : 1;
    return (n * 60 + 30) * 60_000;
  }

  const tokens = t
    .replace(/[^a-z0-9.\s]/g, " ")
    .split(/\s+/)
    .map((token) => token.replace(/^\.+|\.+$/g, "")) 
    .filter(Boolean);
  let total = 0;
  let found = false;

  for (let i = 0; i < tokens.length; i++) {
    const unit = unitMs(tokens[i]);
    if (unit === null) continue;

    let n: number | null = null;
    if (i >= 2) n = parseNumber([tokens[i - 2], tokens[i - 1]]);
    if (n === null && i >= 1) n = parseNumber([tokens[i - 1]]);
    if (n === null) continue;

    total += n * unit;
    found = true;
  }
  return found ? Math.round(total) : null;
}

function describeDuration(ms: number): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;

  const parts: string[] = [];
  if (h) parts.push(`${h} hour${h === 1 ? "" : "s"}`);
  if (m) parts.push(`${m} minute${m === 1 ? "" : "s"}`);
  if (s && !h) parts.push(`${s} second${s === 1 ? "" : "s"}`);
  return parts.join(" ") || "a moment";
}

// --- Working out what the user asked for ---

const TIMER_WORD = /\b(timer|timers|countdown|alarm|wake me)\b/;
const FOCUS_WORD = /\b(pomodoro|focus\s+(session|sprint|block|timer|mode))\b/;
const FOCUS_VERB = /\b(start|begin|set|let'?s|lets|run|need|want|time for)\b/;
const TIMER_VERB = /\b(set|start|make|create|begin|run)\b/;
const CANCEL =
  /\b(cancel|delete|clear|remove|abort)\b|\bstop (the|my|that|this) (timers?|focus|pomodoro|alarm|countdown)/;
const STATUS = /\b(how much|how long|time left|remaining|what'?s left|left on)\b/;

type Intent =
  | { kind: "cancel" }
  | { kind: "status" }
  | { kind: "focus"; ms: number }
  | { kind: "timer"; ms: number | null };

function detectIntent(userText: string): Intent | null {
  const t = userText.toLowerCase();
  const timerWord = TIMER_WORD.test(t);
  const focusWord = FOCUS_WORD.test(t);
  if (!timerWord && !focusWord) return null;

  if (CANCEL.test(t)) return { kind: "cancel" };
  if (STATUS.test(t)) return { kind: "status" };

  const ms = parseDurationMs(t);
  if (focusWord && FOCUS_VERB.test(t)) return { kind: "focus", ms: ms ?? DEFAULT_FOCUS_MS };
  if (timerWord && (ms !== null || TIMER_VERB.test(t))) return { kind: "timer", ms };
  return null;
}



async function listTimers(): Promise<Reminder[]> {
  const all = await invoke<Reminder[]>("list_reminders");
  return all.filter((r) => /^(timer|focus)-/.test(r.id));
}

async function removeTimers(kind?: "timer" | "focus"): Promise<number> {
  const timers = (await listTimers()).filter((r) => !kind || r.id.startsWith(`${kind}-`));
  for (const timer of timers) await invoke("delete_reminder", { id: timer.id });
  return timers.length;
}

async function addTimer(kind: "timer" | "focus", ms: number, text: string) {
  const id = `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await invoke("add_reminder", { id, text, dueMs: Date.now() + ms });
}

function checkRange(ms: number): string | null {
  if (ms < SHORTEST_MS) return "That's too short for a timer.";
  if (ms > LONGEST_MS) return "That's longer than a day. Ask me for a reminder instead.";
  return null;
}


export async function handleTimerRequest(userText: string): Promise<string | null> {
  const intent = detectIntent(userText);
  if (!intent) return null;

  if (!("__TAURI_INTERNALS__" in window)) {
    return "Timers only work in the desktop app, I'm afraid.";
  }

  try {
    if (intent.kind === "cancel") {
      const n = await removeTimers();
      if (n === 0) return "You don't have any timers running.";
      return n === 1 ? "Done, timer cancelled." : `Done, I cancelled ${n} timers.`;
    }

    if (intent.kind === "status") {
      const timers = await listTimers();
      if (timers.length === 0) return "You don't have any timers running.";
      const now = Date.now();
      const parts = timers.map((timer) => {
        const label = timer.id.startsWith("focus-") ? "Focus session" : "Timer";
        return `${label}: ${describeDuration(Math.max(1000, timer.dueMs - now))} left`;
      });
      return `${parts.join(". ")}.`;
    }

    if (intent.kind === "focus") {
      const problem = checkRange(intent.ms);
      if (problem) return problem;
      await removeTimers("focus"); // a new focus session replaces the old one
      const length = describeDuration(intent.ms);
      await addTimer(
        "focus",
        intent.ms,
        `Focus session done. ${length} of real work. Take a break, you earned it.`
      );
      return `Focus session started: ${length}. I'll stay quiet until it's done.`;
    }

    // intent.kind === "timer"
    if (intent.ms === null) {
      return `How long should I set it for? Try "set a timer for 10 minutes".`;
    }
    const problem = checkRange(intent.ms);
    if (problem) return problem;
    const length = describeDuration(intent.ms);
    await addTimer("timer", intent.ms, `Time's up! Your ${length} timer is done.`);
    return `Timer set for ${length}.`;
  } catch (err) {
    console.warn("Timer request failed:", err);
    return "Something went wrong with that timer. Try again in a moment.";
  }
}