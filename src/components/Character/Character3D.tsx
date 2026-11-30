import { Canvas, useFrame } from "@react-three/fiber";
import { useRef, useEffect } from "react";
import type { Group, Mesh } from "three";
import type { Emotion } from "../../logic/doo/types";
import { mouth } from "../../logic/doo/mouthLevel";

type Props = {
  emotion: Emotion;
  isTalking?: boolean;
  isListening?: boolean;
};

const EMOTION_COLOR: Record<Emotion, string> = {
  neutral: "#8b8f98",
  playful: "#7dd3fc",
  teasing: "#fb923c",
  curious: "#c084fc",
  happy: "#fcd34d",
  excited: "#f472b6",
  surprised: "#5eead4",
  sad: "#93a5cf",
  sleepy: "#b4a7d6",
};

const TARGET_SCALE: Record<Emotion, number> = {
  neutral: 1,
  playful: 1.1,
  teasing: 0.95,
  curious: 1.2,
  happy: 1.08,
  excited: 1.15,
  surprised: 1.2,
  sad: 0.9,
  sleepy: 0.92,
};

// How "open" each eye is, as a vertical scale multiplier
const EYE_OPENNESS: Record<Emotion, number> = {
  neutral: 1,  // 1 = normal, below 1: squinting, above 1: wide open
  playful: 1.15,
  teasing: 0.45,
  curious: 1.5,
  happy: 0.8,
  excited: 1.35,
  surprised: 1.7,
  sad: 0.75,
  sleepy: 0.35,
};

// Idle side-to-side sway, how far and how fast
const SWAY: Record<Emotion, { amplitude: number; speed: number }> = {
  neutral: { amplitude: 0.1, speed: 0.6 },
  playful: { amplitude: 0.2, speed: 1.0 },
  teasing: { amplitude: 0.1, speed: 0.6 },
  curious: { amplitude: 0.25, speed: 1.2 },
  happy: { amplitude: 0.15, speed: 0.9 },
  excited: { amplitude: 0.3, speed: 1.6 },
  surprised: { amplitude: 0.05, speed: 0.4 },
  sad: { amplitude: 0.05, speed: 0.35 },
  sleepy: { amplitude: 0.04, speed: 0.25 },
};

const REACTION_DURATION = 0.5; 

function DooCharacter({ emotion, isTalking = false, isListening = false }: Props) {
  const groupRef = useRef<Group>(null);
  const leftEyeRef = useRef<Mesh>(null);
  const rightEyeRef = useRef<Mesh>(null);
  const antennaTipRef = useRef<Mesh>(null);
  const mouthRef = useRef<Mesh>(null);

  const scaleRef = useRef(1);
  const blinkTimerRef = useRef(0);
  const nextBlinkAtRef = useRef(2 + Math.random() * 3);
  const blinkProgressRef = useRef(0);
  const talkTimerRef = useRef(0);

  // Reaction trigger: fires once whenever emotion actually changes 
  const prevEmotionRef = useRef(emotion);
  const reactionActiveRef = useRef(false);
  const reactionTimeRef = useRef(0);

  useEffect(() => {
    if (prevEmotionRef.current !== emotion) {
      reactionActiveRef.current = true;
      reactionTimeRef.current = 0;
      prevEmotionRef.current = emotion;
    }
  }, [emotion]);

  useFrame((state, delta) => {
    const group = groupRef.current;
    if (!group) return;

    // idle "breathing" bob
    const idleBob = Math.sin(state.clock.elapsedTime * 1.5) * 0.08;

    // gentle side-to-side sway instead of a continuous spin
    const sway = SWAY[emotion];
    group.rotation.y = Math.sin(state.clock.elapsedTime * sway.speed) * sway.amplitude;

    // smoothly lerp overall scale toward the target for the current emotion
    const target = TARGET_SCALE[emotion];
    scaleRef.current += (target - scaleRef.current) * 0.08;

    // One-time reaction pulse on emotion change
    let reactionOffsetY = 0;
    let reactionScaleBoost = 1;

    if (reactionActiveRef.current) {
      reactionTimeRef.current += delta;
      const t = Math.min(reactionTimeRef.current / REACTION_DURATION, 1);
      const pulse = Math.sin(t * Math.PI); // 0 -> 1 -> 0 shape

      switch (emotion) {
        case "playful":
          reactionOffsetY = pulse * 0.3; // quick upward hop
          break;
        case "happy":
          reactionOffsetY = pulse * 0.2; // small happy bounce
          break;
        case "excited":
          reactionOffsetY = pulse * 0.45; // big hop
          reactionScaleBoost = 1 + pulse * 0.08;
          break;
        case "teasing":
          reactionScaleBoost = 1 - pulse * 0.15; // brief recoil/shrink
          break;
        case "curious":
          reactionScaleBoost = 1 + pulse * 0.15; // quick perk-up pop
          break;
        case "surprised":
          reactionScaleBoost = 1 + pulse * 0.25; // startled jump
          reactionOffsetY = pulse * 0.15;
          break;
        case "sad":
          reactionOffsetY = -pulse * 0.15; // slump
          reactionScaleBoost = 1 - pulse * 0.06;
          break;
        default:
          reactionOffsetY = -pulse * 0.1; // small settle-down
      }

      if (t >= 1) reactionActiveRef.current = false;
    }

    group.position.y = idleBob + reactionOffsetY;
    group.scale.setScalar(scaleRef.current * reactionScaleBoost);

    // head tilt while listening
    const targetTilt = isListening ? 0.14 : 0;
    group.rotation.z += (targetTilt - group.rotation.z) * 0.1;

    // antenna tip pulsing glow (faster while listening)
    if (antennaTipRef.current) {
      const glowSpeed = isListening ? 8 : 3;
      const glowSize = isListening ? 0.25 : 0.1;
      const glowPulse = 1 + Math.sin(state.clock.elapsedTime * glowSpeed) * glowSize;
      antennaTipRef.current.scale.setScalar(glowPulse);
    }

    //   BLINKING
    blinkTimerRef.current += delta;
    const BLINK_DURATION = 0.15;

    if (blinkTimerRef.current >= nextBlinkAtRef.current) {
      blinkProgressRef.current += delta / BLINK_DURATION;
      if (blinkProgressRef.current >= 1) {
        blinkProgressRef.current = 0;
        blinkTimerRef.current = 0;
        nextBlinkAtRef.current = 2 + Math.random() * 3;
      }
    }

    const blinkAmount =
      blinkProgressRef.current <= 0.5
        ? blinkProgressRef.current * 2
        : (1 - blinkProgressRef.current) * 2;

    const baseOpenness = EYE_OPENNESS[emotion];
    const currentOpenness = baseOpenness * (isListening ? 1.2 : 1) * (1 - blinkAmount * 0.9);

    if (leftEyeRef.current) leftEyeRef.current.scale.y = currentOpenness;
    if (rightEyeRef.current) rightEyeRef.current.scale.y = currentOpenness;

    //  MOUTH 
    if (mouthRef.current) {
      if (isTalking && mouth.active) {
        // real audio, follow how loud the voice is
        const mouthTarget = 0.25 + mouth.level * 1.1;
        mouthRef.current.scale.y += (mouthTarget - mouthRef.current.scale.y) * 0.5;
      } else if (isTalking) {
        // basic voice, open and close in a rhythm
        talkTimerRef.current += delta * 10;
        const talkOpen = 0.3 + Math.abs(Math.sin(talkTimerRef.current)) * 0.7;
        mouthRef.current.scale.y = talkOpen;
      } else {
        mouthRef.current.scale.y += (0.25 - mouthRef.current.scale.y) * 0.1;
      }
    }
  });

  return (
    <group ref={groupRef}>
      {/* Body */}
      <mesh scale={[1, 1.15, 1]}>
        <sphereGeometry args={[0.6, 32, 32]} />
        <meshStandardMaterial color={EMOTION_COLOR[emotion]} roughness={0.5} />
      </mesh>

      {/* Eyes */}
      <mesh ref={leftEyeRef} position={[-0.2, 0.15, 0.52]}>
        <sphereGeometry args={[0.09, 16, 16]} />
        <meshStandardMaterial color="#1f2937" />
      </mesh>
      <mesh ref={rightEyeRef} position={[0.2, 0.15, 0.52]}>
        <sphereGeometry args={[0.09, 16, 16]} />
        <meshStandardMaterial color="#1f2937" />
      </mesh>

      {/* Mouth */}
      <mesh ref={mouthRef} position={[0, -0.08, 0.56]} scale={[1, 0.25, 1]}>
        <sphereGeometry args={[0.12, 16, 16]} />
        <meshStandardMaterial color="#1f2937" />
      </mesh>

      {/* Antenna */}
      <mesh position={[0, 0.85, 0]}>
        <cylinderGeometry args={[0.02, 0.02, 0.35, 8]} />
        <meshStandardMaterial color="#4b5563" />
      </mesh>
      <mesh ref={antennaTipRef} position={[0, 1.05, 0]}>
        <sphereGeometry args={[0.07, 16, 16]} />
        <meshStandardMaterial
          color={EMOTION_COLOR[emotion]}
          emissive={EMOTION_COLOR[emotion]}
          emissiveIntensity={0.8}
        />
      </mesh>
    </group>
  );
}

export default function Character3D({ emotion, isTalking = false, isListening = false }: Props) {
  return (
    <div style={{ width: "200px", height: "200px" }}>
      <Canvas camera={{ position: [0, 0, 3] }}>
        <ambientLight intensity={0.6} />
        <directionalLight position={[2, 2, 2]} intensity={1} />
        <DooCharacter emotion={emotion} isTalking={isTalking} isListening={isListening} />
      </Canvas>
    </div>
  );
}