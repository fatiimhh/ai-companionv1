

const GREETINGS = new Set(["hey", "hay", "hi", "hello", "ok", "okay", "yo"]);

// The wake phrase is "hey doo" but we accept a few common mishearings of "doo" 
const NAME_SPELLINGS = new Set(["doo", "dew", "due", "duo", "dooh", "dou", "dua"]);

export function matchesWakePhrase(transcript: string): boolean {
  const words = transcript
    .toLowerCase()
    .replace(/[^a-z' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);

// The wake phrase must be 2-20 words long starts with a greeting
    if (words.length < 2 || words.length > 20) return false;
  if (!GREETINGS.has(words[0])) return false;

  const second = words[1];
  if (NAME_SPELLINGS.has(second)) return true;

  
  // Accept "do" as a valid second word if the transcript is exactly two words long
  return second === "do" && words.length === 2;
}