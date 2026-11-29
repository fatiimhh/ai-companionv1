import { useState, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import Character3D from "./components/Character/Character3D";
import ChatBubble from "./components/ChatBubble/ChatBubble";
import { useWakeWord } from "./hooks/useWakeWord";
import type { Emotion } from "./logic/doo/types";
import type { Reminder } from "./logic/doo/reminders";

const inDesktopApp = "__TAURI_INTERNALS__" in window;

function App() {
  const [showBubble, setShowBubble] = useState(false);
  const [emotion, setEmotion] = useState<Emotion>("neutral");
  const [isTalking, setIsTalking] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [reminderQueue, setReminderQueue] = useState<Reminder[]>([]);
  const [pendingSummon, setPendingSummon] = useState(false);

  const [wakeEnabled, setWakeEnabled] = useState(() => {
    try {
      return localStorage.getItem("doo.wakeWord") === "on";
    } catch {
      return false;
    }
  });
  const [lastHeard, setLastHeard] = useState("");
  const [wakeFlash, setWakeFlash] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem("doo.wakeWord", wakeEnabled ? "on" : "off");
    } catch {
      // ignore
    }
  }, [wakeEnabled]);

  // "Hey Doo" checked on this computer paused while Doo talks or a conversation is running
  const { status: wakeStatus, progress: wakeProgress } = useWakeWord({
    enabled: inDesktopApp && wakeEnabled,
    paused: isTalking || isListening,
    onHeard: (text) => setLastHeard(text),
    onWake: () => {
      setWakeFlash(true);
      window.setTimeout(() => setWakeFlash(false), 2000);
      setShowBubble(true);
      setPendingSummon(true);
    },
  });

  // Rust tells us when a reminder is due or when Doo is summoned (hotkey / tray menu)
  useEffect(() => {

    if (!inDesktopApp) return; // only listen for events in the desktop app

    let cancelled = false;
    const unlisteners: Array<() => void> = [];

    const register = async () => {
      try {
        const offReminder = await listen<Reminder>("reminder-due", (event) => {
          setReminderQueue((queue) => [...queue, event.payload]);
          setShowBubble(true);
        });
        const offSummon = await listen("summon", () => {
          setShowBubble(true);
          setPendingSummon(true);
        });

        if (cancelled) {
          offReminder();
          offSummon();
        } else {
          unlisteners.push(offReminder, offSummon);
        }
      } catch (err) {
        console.warn("Could not listen for Doo events:", err);
      }
    };
    void register();

    return () => {
      cancelled = true;
      unlisteners.forEach((off) => off());
    };
  }, []);

  const handleCharacterClick = () => {
    setShowBubble(!showBubble);
  };

  const wakeText =
    wakeStatus === "loading"
      ? wakeProgress > 0 && wakeProgress < 100
        ? `Loading wake-word model… ${wakeProgress}% (first time only)`
        : "Starting up…"
      : wakeStatus === "listening"
        ? 'Listening for "Hey Doo"'
        : wakeStatus === "error"
          ? "Wake word failed, check the console"
          : "";

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "flex-end",
        position: "relative",
        padding: "20px",
      }}
    >
      {inDesktopApp && (
        <div
          style={{
            position: "absolute",
            left: 16,
            bottom: 16,
            maxWidth: 240,
            fontFamily: "sans-serif",
            fontSize: 12,
            color: "#374151",
          }}
        >
          <button
            type="button"
            onClick={() => setWakeEnabled((on) => !on)}
            style={{
              padding: "6px 10px",
              borderRadius: 8,
              border: "1px solid #d1d5db",
              background: wakeEnabled ? "#dbeafe" : "#f3f4f6",
              cursor: "pointer",
            }}
          >
            {wakeEnabled ? "Wake word: on" : "Wake word: off"}
          </button>
          {wakeText && <div style={{ marginTop: 6 }}>{wakeText}</div>}
          {wakeEnabled && lastHeard && (
            <div style={{ marginTop: 4, color: "#6b7280" }}>Heard: "{lastHeard}"</div>
          )}
          {wakeFlash && <div style={{ marginTop: 4, color: "#15803d" }}>✓ Hey Doo detected</div>}
        </div>
      )}

      {showBubble && (
        <ChatBubble
          emotion={emotion}
          setEmotion={setEmotion}
          setIsTalking={setIsTalking}
          setIsListening={setIsListening}
          reminderQueue={reminderQueue}
          onReminderShown={(id) =>
            setReminderQueue((queue) => queue.filter((r) => r.id !== id))
          }
          pendingSummon={pendingSummon}
          onSummonHandled={() => setPendingSummon(false)}
        />
      )}

      <div onClick={handleCharacterClick}>
        <Character3D emotion={emotion} isTalking={isTalking} isListening={isListening} />
      </div>
    </div>
  );
}

export default App;