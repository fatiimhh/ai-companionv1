import { detectMood } from "./rules";
import { getDooResponse } from "./responses";
import { detectEmotion } from "./emotion";
import {
  getGroqReply,
  streamGroqReply,
  type ChatTurn,
  type StreamHandlers,
} from "../../hooks/services/groqService";
import type { DooContext } from "./types";

export type DooReply = {
  response: string;
  mood: ReturnType<typeof detectMood>;
  emotion: ReturnType<typeof detectEmotion>;
  source: "llm" | "offline";
};

export async function generateDooReply(
  input: string,
  context: DooContext,
  history: ChatTurn[] = [],
  facts: string[] = [],
  handlers?: StreamHandlers // to get the reply piece by piece passe these
): Promise<DooReply> {
  const mood = detectMood(input, context);
  const fallbackEmotion = detectEmotion(input, context.messageCount);

  const llmReply = handlers
    ? await streamGroqReply(input, history, facts, handlers)
    : await getGroqReply(input, history, facts);

  if (llmReply) {
    return {
      response: llmReply.text,
      mood,
      // the AI's own choice wins keywords are only the backup
      emotion: llmReply.emotion ?? fallbackEmotion,
      source: "llm",
    };
  }

  const response = getDooResponse(input, mood);
  return { response, mood, emotion: fallbackEmotion, source: "offline" };
}