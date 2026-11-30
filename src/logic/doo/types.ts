export type Mood = "playful" | "teasing" | "neutral";

export type Emotion =
  | "neutral"
  | "playful"
  | "teasing"
  | "curious"
  | "happy"
  | "excited"
  | "surprised"
  | "sad"
  | "sleepy";

export type DooContext = {
  lastMessages: string[];
  messageCount: number;
};