import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./ChatBubble.css";
import ChatHeader from "./ChatHeader";
import Message from "./Message";
import { generateDooReply } from "../../logic/doo/personality";
import type { Emotion, DooContext } from "../../logic/doo/types";
import { loadMemory, saveMemory, extractName, type DooMemory } from "../../logic/doo/memory";
import { extractFacts } from "../../hooks/services/groqService";
import { transcribeAudio } from "../../hooks/services/groqAudioService";
import { useVoiceRecorder } from "../../hooks/useVoiceRecorder";
import { useConversationMode, type EndReason } from "../../hooks/useConversationMode";
import { handleReminderRequest, type Reminder } from "../../logic/doo/reminders";
import { speakNatural, stopNaturalSpeech, createSpeechStream } from "../../logic/doo/speech";
import { mouth } from "../../logic/doo/mouthLevel";
import { handleTimerRequest } from "../../logic/doo/timers";


type MessageType = {
  text: string;
  sender: "user" | "ai";
};

type ChatBubbleProps = {
  emotion: Emotion;
  setEmotion: React.Dispatch<React.SetStateAction<Emotion>>;
  setIsTalking: React.Dispatch<React.SetStateAction<boolean>>;
  setIsListening: React.Dispatch<React.SetStateAction<boolean>>;
  reminderQueue: Reminder[];
  onReminderShown: (id: string) => void;
  pendingSummon: boolean;
  onSummonHandled: () => void;
};

const FRESH_MEMORY: DooMemory = { userName: null, history: [], facts: [] };

// to clean up text for speech synthesis, removing emojis and extra whitespace
function cleanForSpeech(text: string): string {
  return text
    .replace(
      /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D\u20E3]/gu,
      ""
    )
    .replace(/\s{2,}/g, " ")
    .trim();
}

function pickVoice(): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;
  const english = voices.filter((v) => v.lang.startsWith("en"));
  return (
    english.find((v) => v.localService) ??
    voices.find((v) => v.localService) ??
    null
  );
}

function MicIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <line x1="12" y1="18" x2="12" y2="22" />
      <line x1="8" y1="22" x2="16" y2="22" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

function WaveIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <line x1="4" y1="10" x2="4" y2="14" />
      <line x1="8" y1="6" x2="8" y2="18" />
      <line x1="12" y1="3" x2="12" y2="21" />
      <line x1="16" y1="7" x2="16" y2="17" />
      <line x1="20" y1="10" x2="20" y2="14" />
    </svg>
  );
}

let hasGreetedThisLaunch = false;

function ChatBubble({
  emotion,
  setEmotion,
  setIsTalking,
  setIsListening,
  reminderQueue,
  onReminderShown,
  pendingSummon,
  onSummonHandled,
}: ChatBubbleProps) {
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [handsFree, setHandsFree] = useState(false);
  const [memoryReady, setMemoryReady] = useState(false);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState("");
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const voiceRef = useRef<SpeechSynthesisVoice | null>(null);
  const currentUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const handledRemindersRef = useRef<Set<string>>(new Set());
  const speakTokenRef = useRef(0);
  const warnedAboutTermsRef = useRef(false);

  // Always holds the latest memory so background updates never use a stale copy
  const memoryRef = useRef<DooMemory>(FRESH_MEMORY);

  const [messages, setMessages] = useState<MessageType[]>([
    { text: "Hey I'm Doo. Try me", sender: "ai" },
  ]);
  const [context, setContext] = useState<DooContext>({ lastMessages: [], messageCount: 0 });

  // Single place that updates memory: keeps the live copy current and saves to disk
  const applyMemory = (next: DooMemory) => {
    memoryRef.current = next;
    void saveMemory(next);
  };

  // Fallback voice: the browser's built-in speech
  const speakWithBrowserVoice = (spokenText: string, token: number) => {
    mouth.active = false; //  the mouth uses its own rhythm
    const utterance = new SpeechSynthesisUtterance(spokenText);
    if (voiceRef.current) utterance.voice = voiceRef.current;
    utterance.rate = 1.05;
    utterance.pitch = 1.1;
    currentUtteranceRef.current = utterance;

    const stop = () => {
      if (speakTokenRef.current === token) {
        setIsTalking(false);
        setIsSpeaking(false);
      }
    };
    utterance.onstart = () => {
      if (speakTokenRef.current === token) setIsTalking(true);
    };
    utterance.onend = stop;
    utterance.onerror = stop;
    window.speechSynthesis.speak(utterance);
  };

  const stopAllSpeech = () => {
    speakTokenRef.current += 1; // anything still playing is now out of date
    stopNaturalSpeech();
    window.speechSynthesis.cancel();
    currentUtteranceRef.current = null;
    setIsTalking(false);
    setIsSpeaking(false);
  };

  // Tells the user once if the natural voice is blocked by Groq's model terms
  const warnAboutTerms = (error?: string) => {
    if (!error || !/terms/i.test(error) || warnedAboutTermsRef.current) return;
    warnedAboutTermsRef.current = true;
    setMessages((prev) => [
      ...prev,
      {
        text: "To use my natural voice, accept the Orpheus model terms in the Groq console. Until then I'll use the basic voice.",
        sender: "ai",
      },
    ]);
  };

  // Speaks a finished piece of text: natural Groq voice first, browser voice as a fallback
  const speak = (text: string) => {
    const spokenText = cleanForSpeech(text);
    if (!spokenText) return;

    stopAllSpeech(); // stop any speech that's still playing
    const token = speakTokenRef.current;

// The natural voice is preferred, but if it fails (blocked by terms or network) the browser voice is used
    setIsSpeaking(true);

    const stillCurrent = () => speakTokenRef.current === token;
    const finish = () => {
      if (stillCurrent()) {
        setIsTalking(false);
        setIsSpeaking(false);
      }
    };

    void speakNatural(spokenText, {
      onStart: () => {
        if (stillCurrent()) setIsTalking(true);
      },
      onEnd: finish,
    }).then(({ ok, error }) => {
      if (ok || !stillCurrent()) return;
      warnAboutTerms(error);
      speakWithBrowserVoice(spokenText, token);
    });

    // Safety net in case the speech never reports that it ended
    setTimeout(finish, Math.min(90000, 10000 + spokenText.length * 150));
  };

  const handleClearChat = () => {
    stopAllSpeech(); // stop any speech that's still playing
    setEmotion("neutral");

    const name = memoryRef.current.userName;
    setMessages([
      { text: name ? `Fresh start, ${name}. What's up?` : "Fresh start. What's up?", sender: "ai" },
    ]);
    setContext({ lastMessages: [], messageCount: 0 });

    // wipe the saved conversation, but keep the name and learned facts
    applyMemory({ ...memoryRef.current, history: [] });
  };

  useEffect(() => {
    let cancelled = false;
    loadMemory().then((loaded) => {
      if (cancelled) return;
      memoryRef.current = loaded;
      setContext({
        lastMessages: loaded.history.map((h) => h.content),
        messageCount: 0,
      });

      // Restore chat messages from memory
      const restored: MessageType[] = loaded.history.map((h) => ({
        text: h.content,
        sender: (h.role === "user" ? "user" : "ai") as MessageType["sender"],
      }));

      if (restored.length > 0) {
        // to only greet once per app launch not on every popup open
        if (loaded.userName && !hasGreetedThisLaunch) {
          restored.push({
            text: `Hey ${loaded.userName}, I'm back. Miss me?`,
            sender: "ai",
          });
        }
        setMessages(restored);
      } else if (loaded.userName) {
        setMessages([{ text: `Hey ${loaded.userName}, I'm back. Miss me?`, sender: "ai" }]);
      }

      hasGreetedThisLaunch = true;
      setMemoryReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const loadVoice = () => {
      voiceRef.current = pickVoice();
    };
    loadVoice();
    window.speechSynthesis.addEventListener("voiceschanged", loadVoice);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", loadVoice);
  }, []);

  // Only the desktop app can tell whether a key is saved
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    invoke<boolean>("has_api_key")
      .then(setHasKey)
      .catch(() => setHasKey(null));
  }, []);

    // When a reminder or timer comes due: show it in the chat, say it out loud, save it to history
  useEffect(() => {
    if (!memoryReady || reminderQueue.length === 0) return;

    const reminder = reminderQueue[0];
    if (handledRemindersRef.current.has(reminder.id)) {
      onReminderShown(reminder.id);
      return;
    }
    handledRemindersRef.current.add(reminder.id);

    // Timers and focus sessions already hold their full sentence, reminders get a prefix
    const isTimer = /^(timer|focus)-/.test(reminder.id);
    const text = isTimer ? reminder.text : `Reminder: ${reminder.text}`;
    const feeling: Emotion = isTimer ? "excited" : "playful";

    setMessages((prev) => [...prev, { text, sender: "ai" }]);
    setEmotion(feeling);
    speak(text);

    const latest = memoryRef.current;
    applyMemory({
      ...latest,
      history: [...latest.history, { role: "assistant", content: text, emotion: feeling }],
    });

    onReminderShown(reminder.id);
  }, [reminderQueue, memoryReady]);


  const handleSend = async (overrideText?: string) => {
    const userText = overrideText ?? input;
    if (!userText.trim() || !memoryReady) return;

    setMessages((prev) => [...prev, { text: userText, sender: "user" }]);
    if (!overrideText) setInput("");
    setIsTyping(true);

    const detectedName = extractName(userText);

    const nextContext: DooContext = {
      lastMessages: [...context.lastMessages, userText],
      messageCount: context.messageCount + 1,
    };

    const before = memoryRef.current;

    // "remind me" messages are handled here
    const reminderReply = 
    (await handleReminderRequest(userText)) ?? (await handleTimerRequest(userText));

    let result: { response: string; emotion: Emotion };

    if (reminderReply) {
      const text = reminderReply;
      result = { response: text, emotion: "playful" };
      setMessages((prev) => [...prev, { text, sender: "ai" }]);
      setContext(nextContext);
      setEmotion("playful");
      setIsTyping(false);
      speak(text);
    } else {

// The normal case: generate a reply from the AI, stream it to the chat, and speak it
      stopAllSpeech();
      const token = speakTokenRef.current;
      setIsSpeaking(true);
      const stillCurrent = () => speakTokenRef.current === token;

      const speech = createSpeechStream({
        onStart: () => {
          if (stillCurrent()) setIsTalking(true);
        },
        onEnd: () => {
          if (stillCurrent()) {
            setIsTalking(false);
            setIsSpeaking(false);
          }
        },
      });

      const reply = await generateDooReply(userText, nextContext, before.history, before.facts, {
        onEmotion: (e) => setEmotion(e),
        onText: (visible) => {
          setIsTyping(false);
          setStreamingText(visible);
        },
        onDelta: (piece) => speech.feed(piece),
      });

      setStreamingText("");
      setMessages((prev) => [...prev, { text: reply.response, sender: "ai" }]);
      setContext(nextContext);
      setEmotion(reply.emotion);
      setIsTyping(false);
      result = { response: reply.response, emotion: reply.emotion };

      if (reply.source === "llm") {
        void speech.end().then(({ ok, error }) => {
          if (ok || !stillCurrent()) return;
          // the natural voice failed: use the basic one for the whole reply
          warnAboutTerms(error);
          const spoken = cleanForSpeech(reply.response);
          if (spoken) {
            speakWithBrowserVoice(spoken, token);
          } else {
            setIsTalking(false);
            setIsSpeaking(false);
          }
        });
      } else {
        // offline reply: nothing was streamed sooo speak it the normal way
        void speech.end();
        speak(reply.response);
      }

      // safety net so Doo can never get stuck "speaking" and deaf
      setTimeout(
        () => {
          if (stillCurrent()) {
            setIsTalking(false);
            setIsSpeaking(false);
          }
        },
        Math.min(90000, 15000 + reply.response.length * 150)
      );
    }

    // save the new exchange right away (re-reading the latest memory)
    const latest = memoryRef.current;
    applyMemory({
      ...latest,
      userName: latest.userName ?? detectedName,
      history: [
        ...latest.history,
        { role: "user", content: userText },
        { role: "assistant", content: result.response, emotion: result.emotion },
      ],
    });

    // learn lasting facts in the background so replies aren't slowed down
    void extractFacts(userText, memoryRef.current.facts).then((newFacts) => {
      if (!newFacts) return;
      console.info("Doo facts updated:", newFacts);
      applyMemory({ ...memoryRef.current, facts: newFacts });
    });
  };

  
  // tries to transcribe the audio blob, then sends it as a message if successful
  const handleRecordingComplete = async (blob: Blob): Promise<boolean> => {
    setIsTranscribing(true);
    const text = await transcribeAudio(blob);
    setIsTranscribing(false);
    if (text) {
      void handleSend(text);
      return true;
    }
    return false;
  };

  const handleConversationEnd = (reason: EndReason) => {
    setHandsFree(false);
    if (reason === "mic-error") {
      setMessages((prev) => [
        ...prev,
        {
          text: "I can't reach your microphone. Check that it's allowed and not in use by another app.",
          sender: "ai",
        },
      ]);
    }
  };

  const handleSaveKey = async () => {
    setKeyError(null);
    try {
      await invoke("set_api_key", { key: keyInput });
      setKeyInput("");
      setHasKey(true);
      setMessages((prev) => [
        ...prev,
        { text: "Key saved. I'm properly awake now.", sender: "ai" },
      ]);
    } catch (err) {
      setKeyError(String(err));
    }
  };

  // Onemessage recording (click to start, click to stop)
  const { isRecording, toggleRecording } = useVoiceRecorder(handleRecordingComplete);

  // Hands-free conversation--- listens, answers, listens again until you go quiet
  const { phase } = useConversationMode({
    active: handsFree,
    paused: isTyping || isTranscribing || isSpeaking,
    onUtterance: handleRecordingComplete,
    onEnd: handleConversationEnd,
  });

  // lets the character know when Doo is listening (it tilts its head and widens its eyes)
  useEffect(() => {
    setIsListening(isRecording || phase !== "off");
  }, [isRecording, phase, setIsListening]);

  useEffect(() => () => setIsListening(false), [setIsListening]);

  // The hotkey (or tray menu) was used: stop talking start listening
  useEffect(() => {
    if (!pendingSummon) return;
    stopAllSpeech();
    setHandsFree(true);
    onSummonHandled();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSummon]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isTyping, isRecording, isTranscribing, phase, streamingText]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") handleSend();
  };

  return (
    <div className="chat-bubble">
      <ChatHeader
        mood={emotion}
        onClear={handleClearChat}
        disabled={isTyping || streamingText !== ""}
      />

      <div className="messages-container">
        {messages.map((msg, i) => (
          <Message key={i} text={msg.text} sender={msg.sender} />
        ))}

        {streamingText && <Message text={streamingText} sender="ai" />}

        {isRecording && (
          <div className="typing">
            Listening <span className="dots"></span>
          </div>
        )}

        {phase === "waiting" && (
          <div className="typing">
            Listening, go ahead <span className="dots"></span>
          </div>
        )}

        {phase === "hearing" && (
          <div className="typing">
            Hearing you <span className="dots"></span>
          </div>
        )}

        {isTranscribing && (
          <div className="typing">
            Transcribing <span className="dots"></span>
          </div>
        )}

        {isTyping && (
          <div className="typing">
            Doo is thinking <span className="dots">...</span>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {hasKey === false && (
        <div className="key-banner">
          <p>
            I'm on basic canned replies. Paste a free Groq key (from console.groq.com) to
            unlock the real me.
          </p>
          <div className="key-row">
            <input
              type="password"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="gsk_..."
            />
            <button type="button" onClick={handleSaveKey}>
              Save
            </button>
          </div>
          {keyError && <p className="key-error">{keyError}</p>}
        </div>
      )}

      <div className="input-container">
        <button
          type="button"
          onClick={toggleRecording}
          disabled={handsFree}
          className={`mic-button ${isRecording ? "recording" : ""}`}
          title={isRecording ? "Stop recording" : "Record a message"}
          aria-label={isRecording ? "Stop recording" : "Record a message"}
        >
          {isRecording ? <StopIcon /> : <MicIcon />}
        </button>
        <button
          type="button"
          onClick={() => setHandsFree((on) => !on)}
          disabled={isRecording}
          className={`mic-button ${handsFree ? "handsfree" : ""}`}
          title={handsFree ? "End hands-free conversation" : "Start a hands-free conversation"}
          aria-label={handsFree ? "End hands-free conversation" : "Start a hands-free conversation"}
        >
          <WaveIcon />
        </button>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Talk to Doo..."
        />
        <button onClick={() => handleSend()}>Send</button>
      </div>
    </div>
  );
}

export default ChatBubble;