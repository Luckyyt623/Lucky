import { useState, useEffect, useRef, useCallback } from "react";

// ── audio helpers ──────────────────────────────────────────────────────────
function playDoneChime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.type = "sine";
      osc.frequency.value = freq;
      const t = ctx.currentTime + i * 0.13;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.35, t + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
      osc.start(t);
      osc.stop(t + 0.45);
    });
  } catch (_) {}
}

function playActivateBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.18);
  } catch (_) {}
}

function speak(text, onEnd) {
  if (!window.speechSynthesis) { onEnd && onEnd(); return; }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = 1.05;
  u.pitch = 1.1;
  u.volume = 1;
  const voices = window.speechSynthesis.getVoices();
  const pref = voices.find(v => v.name.toLowerCase().includes("google") && v.lang.startsWith("en"))
    || voices.find(v => v.lang.startsWith("en-"));
  if (pref) u.voice = pref;
  u.onend = () => onEnd && onEnd();
  window.speechSynthesis.speak(u);
}

// ── Claude API ─────────────────────────────────────────────────────────────
async function askClaude(command, history) {
  const messages = [
    ...history,
    { role: "user", content: command }
  ];
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 1000,
      system: `You are Lucky, a friendly, smart, and concise voice assistant on the user's phone. 
Your responses must be SHORT (1-3 sentences max) because they will be spoken aloud. 
Be warm, helpful, and direct. No markdown, no lists — plain conversational sentences only.
If asked something requiring a long answer, summarize it briefly and offer to elaborate.`,
      messages
    })
  });
  const data = await res.json();
  return data.content?.map(b => b.text || "").join("") || "Sorry, I couldn't process that.";
}

// ── status states ──────────────────────────────────────────────────────────
const STATUS = {
  IDLE: "idle",
  LISTENING_WAKE: "listening_wake",
  ACTIVATED: "activated",
  LISTENING_CMD: "listening_cmd",
  THINKING: "thinking",
  SPEAKING: "speaking",
  ERROR: "error"
};

const STATUS_LABEL = {
  [STATUS.IDLE]: "Tap mic to start",
  [STATUS.LISTENING_WAKE]: 'Listening… say "Lucky"',
  [STATUS.ACTIVATED]: "Lucky activated!",
  [STATUS.LISTENING_CMD]: "Listening for your command…",
  [STATUS.THINKING]: "Lucky is thinking…",
  [STATUS.SPEAKING]: "Lucky is speaking…",
  [STATUS.ERROR]: "Mic not supported"
};

// ── component ──────────────────────────────────────────────────────────────
export default function LuckyAssistant() {
  const [status, setStatus] = useState(STATUS.IDLE);
  const [transcript, setTranscript] = useState("");
  const [response, setResponse] = useState("");
  const [history, setHistory] = useState([]);
  const [log, setLog] = useState([]);
  const recognitionRef = useRef(null);
  const phaseRef = useRef("wake"); // "wake" | "command"
  const cmdBufferRef = useRef("");

  const addLog = useCallback((role, text) => {
    setLog(prev => [...prev.slice(-30), { role, text, id: Date.now() + Math.random() }]);
  }, []);

  // ── speech recognition setup ─────────────────────────────────────────────
  const startListening = useCallback((phase) => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { setStatus(STATUS.ERROR); return; }

    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch (_) {}
    }

    phaseRef.current = phase;
    cmdBufferRef.current = "";

    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = "en-US";
    recognitionRef.current = rec;

    rec.onresult = (e) => {
      let interim = "", final = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript.trim();
        if (e.results[i].isFinal) final += t + " ";
        else interim += t;
      }

      if (phaseRef.current === "wake") {
        const combined = (final + interim).toLowerCase();
        setTranscript(combined);
        if (combined.includes("lucky")) {
          rec.stop();
          playActivateBeep();
          setStatus(STATUS.ACTIVATED);
          setTranscript("");
          setTimeout(() => {
            setStatus(STATUS.LISTENING_CMD);
            startListening("command");
          }, 600);
        }
      } else {
        cmdBufferRef.current = final + interim;
        setTranscript(cmdBufferRef.current);
      }
    };

    rec.onend = () => {
      if (phaseRef.current === "command" && cmdBufferRef.current.trim().length > 2) {
        handleCommand(cmdBufferRef.current.trim());
      }
    };

    rec.onerror = (e) => {
      if (e.error === "no-speech" && phaseRef.current === "command" && cmdBufferRef.current.trim().length > 2) {
        handleCommand(cmdBufferRef.current.trim());
      } else if (e.error !== "no-speech") {
        setStatus(STATUS.LISTENING_WAKE);
        setTimeout(() => startListening("wake"), 800);
      }
    };

    if (phase === "wake") setStatus(STATUS.LISTENING_WAKE);
    rec.start();
  }, []); // eslint-disable-line

  const handleCommand = useCallback(async (cmd) => {
    setStatus(STATUS.THINKING);
    setTranscript("");
    addLog("user", cmd);

    try {
      const reply = await askClaude(cmd, history);
      setResponse(reply);
      addLog("lucky", reply);
      setHistory(prev => [
        ...prev,
        { role: "user", content: cmd },
        { role: "assistant", content: reply }
      ]);
      setStatus(STATUS.SPEAKING);
      speak(reply, () => {
        playDoneChime();
        setStatus(STATUS.LISTENING_WAKE);
        setTimeout(() => startListening("wake"), 400);
      });
    } catch (err) {
      const errMsg = "Sorry, I ran into an error. Please try again.";
      setResponse(errMsg);
      speak(errMsg, () => {
        setStatus(STATUS.LISTENING_WAKE);
        setTimeout(() => startListening("wake"), 400);
      });
    }
  }, [history, addLog, startListening]);

  const toggleListening = () => {
    if (status === STATUS.IDLE || status === STATUS.ERROR) {
      startListening("wake");
    } else {
      if (recognitionRef.current) try { recognitionRef.current.stop(); } catch (_) {}
      window.speechSynthesis.cancel();
      setStatus(STATUS.IDLE);
      setTranscript("");
    }
  };

  useEffect(() => {
    window.speechSynthesis?.getVoices();
    return () => {
      if (recognitionRef.current) try { recognitionRef.current.stop(); } catch (_) {}
      window.speechSynthesis?.cancel();
    };
  }, []);

  // ── derived UI values ────────────────────────────────────────────────────
  const isActive = status !== STATUS.IDLE && status !== STATUS.ERROR;
  const isPulsing = status === STATUS.LISTENING_WAKE || status === STATUS.LISTENING_CMD || status === STATUS.ACTIVATED;
  const isThinking = status === STATUS.THINKING;

  const orbColor = {
    [STATUS.IDLE]: "#1a1a2e",
    [STATUS.LISTENING_WAKE]: "#0d1b4b",
    [STATUS.ACTIVATED]: "#2a5c1a",
    [STATUS.LISTENING_CMD]: "#1a3a5c",
    [STATUS.THINKING]: "#3a1a5c",
    [STATUS.SPEAKING]: "#5c3a1a",
    [STATUS.ERROR]: "#4b0d0d"
  }[status];

  const glowColor = {
    [STATUS.IDLE]: "rgba(100,100,200,0.1)",
    [STATUS.LISTENING_WAKE]: "rgba(80,140,255,0.35)",
    [STATUS.ACTIVATED]: "rgba(80,255,120,0.5)",
    [STATUS.LISTENING_CMD]: "rgba(80,200,255,0.4)",
    [STATUS.THINKING]: "rgba(180,80,255,0.4)",
    [STATUS.SPEAKING]: "rgba(255,160,60,0.4)",
    [STATUS.ERROR]: "rgba(255,60,60,0.3)"
  }[status];

  return (
    <div style={{
      minHeight: "100vh",
      background: "radial-gradient(ellipse at 50% 0%, #0d1117 0%, #050508 100%)",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "space-between",
      fontFamily: "'Georgia', serif",
      color: "#e8e0d5",
      padding: "0 0 24px",
      overflow: "hidden",
      position: "relative"
    }}>

      {/* star field */}
      <div style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}>
        {[...Array(40)].map((_, i) => (
          <div key={i} style={{
            position: "absolute",
            width: i % 5 === 0 ? 2 : 1,
            height: i % 5 === 0 ? 2 : 1,
            borderRadius: "50%",
            background: "white",
            top: `${Math.sin(i * 73.1) * 50 + 50}%`,
            left: `${Math.cos(i * 47.3) * 50 + 50}%`,
            opacity: 0.1 + (i % 7) * 0.05,
            animation: `twinkle ${2 + (i % 4)}s ease-in-out infinite`,
            animationDelay: `${(i % 10) * 0.3}s`
          }} />
        ))}
      </div>

      <style>{`
        @keyframes twinkle {
          0%, 100% { opacity: 0.1; }
          50% { opacity: 0.5; }
        }
        @keyframes pulse-ring {
          0% { transform: scale(1); opacity: 0.6; }
          100% { transform: scale(1.7); opacity: 0; }
        }
        @keyframes think-spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        @keyframes float {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-8px); }
        }
        @keyframes fadeIn {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes shimmer {
          0% { background-position: -200% center; }
          100% { background-position: 200% center; }
        }
        .log-bubble { animation: fadeIn 0.3s ease forwards; }
      `}</style>

      {/* header */}
      <div style={{ width: "100%", textAlign: "center", paddingTop: 36, zIndex: 1 }}>
        <div style={{
          fontSize: 11,
          letterSpacing: 6,
          textTransform: "uppercase",
          color: "#c8a84b",
          marginBottom: 4,
          opacity: 0.8
        }}>Your Personal Assistant</div>
        <div style={{
          fontSize: 42,
          fontWeight: "bold",
          letterSpacing: 3,
          background: "linear-gradient(135deg, #f5d675 0%, #c8a84b 40%, #f5d675 70%, #e8c060 100%)",
          backgroundSize: "200% auto",
          WebkitBackgroundClip: "text",
          WebkitTextFillColor: "transparent",
          animation: "shimmer 3s linear infinite"
        }}>LUCKY</div>
      </div>

      {/* orb area */}
      <div style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 28,
        zIndex: 1,
        width: "100%"
      }}>

        {/* orb button */}
        <div style={{ position: "relative", width: 180, height: 180 }}>
          {/* pulse rings */}
          {isPulsing && [0, 1, 2].map(i => (
            <div key={i} style={{
              position: "absolute",
              inset: 0,
              borderRadius: "50%",
              border: `2px solid ${glowColor}`,
              animation: "pulse-ring 1.8s ease-out infinite",
              animationDelay: `${i * 0.6}s`
            }} />
          ))}

          {/* think spinner */}
          {isThinking && (
            <div style={{
              position: "absolute",
              inset: -8,
              borderRadius: "50%",
              border: "3px solid transparent",
              borderTopColor: "#b060ff",
              borderRightColor: "#b060ff",
              animation: "think-spin 0.9s linear infinite"
            }} />
          )}

          {/* orb */}
          <button
            onClick={toggleListening}
            style={{
              width: 180,
              height: 180,
              borderRadius: "50%",
              background: `radial-gradient(circle at 35% 30%, ${orbColor}dd, ${orbColor}99)`,
              border: `2px solid ${glowColor.replace("0.4", "0.5")}`,
              boxShadow: `0 0 60px ${glowColor}, 0 0 120px ${glowColor.replace("0.4", "0.15")}, inset 0 0 30px rgba(255,255,255,0.05)`,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              transition: "all 0.4s cubic-bezier(.23,1,.32,1)",
              animation: isActive ? "float 3s ease-in-out infinite" : "none",
              position: "relative",
              zIndex: 1
            }}
          >
            {/* icon */}
            <div style={{ fontSize: 52, filter: `drop-shadow(0 0 12px ${glowColor})` }}>
              {status === STATUS.IDLE ? "🎙️"
                : status === STATUS.THINKING ? "✨"
                : status === STATUS.SPEAKING ? "🔊"
                : status === STATUS.ACTIVATED ? "⚡"
                : status === STATUS.ERROR ? "❌"
                : "👂"}
            </div>
          </button>
        </div>

        {/* status label */}
        <div style={{
          fontSize: 15,
          letterSpacing: 1,
          color: status === STATUS.ACTIVATED ? "#7fff7f"
            : status === STATUS.THINKING ? "#c87fff"
            : status === STATUS.SPEAKING ? "#ffb060"
            : "#a0b8d8",
          textAlign: "center",
          minHeight: 20,
          transition: "color 0.3s"
        }}>
          {STATUS_LABEL[status]}
        </div>

        {/* live transcript */}
        {transcript && (
          <div style={{
            background: "rgba(255,255,255,0.04)",
            border: "1px solid rgba(255,255,255,0.08)",
            borderRadius: 16,
            padding: "10px 18px",
            maxWidth: "85vw",
            fontSize: 14,
            color: "#c0d8f0",
            textAlign: "center",
            fontStyle: "italic",
            animation: "fadeIn 0.2s ease"
          }}>
            "{transcript}"
          </div>
        )}
      </div>

      {/* conversation log */}
      <div style={{
        width: "92vw",
        maxWidth: 480,
        maxHeight: "30vh",
        overflowY: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        zIndex: 1,
        paddingBottom: 4
      }}>
        {log.length === 0 && (
          <div style={{
            textAlign: "center",
            color: "rgba(255,255,255,0.15)",
            fontSize: 13,
            padding: "12px 0"
          }}>
            Tap the orb to start · Say "Lucky" to activate
          </div>
        )}
        {log.map(entry => (
          <div key={entry.id} className="log-bubble" style={{
            alignSelf: entry.role === "user" ? "flex-end" : "flex-start",
            maxWidth: "82%",
            background: entry.role === "user"
              ? "linear-gradient(135deg, rgba(80,130,220,0.25), rgba(60,100,180,0.2))"
              : "linear-gradient(135deg, rgba(200,168,75,0.18), rgba(160,120,40,0.15))",
            border: `1px solid ${entry.role === "user" ? "rgba(100,160,255,0.2)" : "rgba(200,168,75,0.2)"}`,
            borderRadius: entry.role === "user" ? "18px 18px 4px 18px" : "18px 18px 18px 4px",
            padding: "8px 14px",
            fontSize: 13.5,
            lineHeight: 1.45,
            color: entry.role === "user" ? "#c0d8f5" : "#f0e0a8"
          }}>
            {entry.role === "lucky" && (
              <div style={{ fontSize: 10, color: "#c8a84b", marginBottom: 3, letterSpacing: 1 }}>LUCKY</div>
            )}
            {entry.text}
          </div>
        ))}
      </div>

      {/* footer hint */}
      <div style={{
        fontSize: 11,
        color: "rgba(255,255,255,0.15)",
        letterSpacing: 0.5,
        marginTop: 8,
        zIndex: 1
      }}>
        ✦ Lucky — Always at your service ✦
      </div>
    </div>
  );
}
