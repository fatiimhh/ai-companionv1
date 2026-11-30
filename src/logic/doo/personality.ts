import { detectMood } from "./rules";
import { getDooResponse } from "./responses";
import { detectEmotion } from "./emotion";
import { getGroqReply, type ChatTurn } from "../../hooks/services/groqService";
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
  facts: string[] = []
): Promise<DooReply> {
  const mood = detectMood(input, context);
  const fallbackEmotion = detectEmotion(input, context.messageCount);

  const llmReply = await getGroqReply(input, history, facts);

  if (llmReply) {
    return {
      response: llmReply.text,
      mood,
      
      emotion: llmReply.emotion ?? fallbackEmotion, // use the AI's detected emotion if available otherwise fallback
      source: "llm",
    };
  }

  const response = getDooResponse(input, mood);
  return { response, mood, emotion: fallbackEmotion, source: "offline" };
}