import React, { useEffect, useRef, useState } from "react";
import {
  IconAlertCircle,
  IconCheck,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconMicrophone,
  IconPlayerStop,
  IconLoader2,
  IconDeviceFloppy,
} from "@tabler/icons-react";
import { transcribeAudio } from "../api";

function formatTimer(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function TranscriptPanel({
  visit,
  collapsed,
  onToggleCollapse,
  onSaveTranscript,
  disabled,
}) {
  const [draft, setDraft] = useState(visit?.transcript || "");
  const [saveState, setSaveState] = useState("idle"); // idle | dirty | saving | saved | error
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [audioError, setAudioError] = useState("");

  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);

  useEffect(() => {
    setDraft(visit?.transcript || "");
    setSaveState("idle");
    setAudioError("");
  }, [visit?.id, visit?.transcript]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const commitTranscript = async (value = draft) => {
    if (!visit || value === (visit.transcript || "")) {
      setSaveState("idle");
      return;
    }
    setSaveState("saving");
    try {
      await onSaveTranscript(value);
      setSaveState("saved");
      setTimeout(() => {
        setSaveState((curr) => (curr === "saved" ? "idle" : curr));
      }, 1600);
    } catch {
      setSaveState("error");
    }
  };

  const startRecording = async () => {
    setAudioError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setAudioError("Audio recording is not supported in this browser. Paste the transcript below instead.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";

      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setRecording(false);

        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        if (blob.size === 0) return;

        setTranscribing(true);
        try {
          const res = await transcribeAudio(blob, {
            visitId: visit.id,
            filename: "visit.webm",
          });
          const text = (res?.text || "").trim();
          if (text) {
            const combined = [draft.trim(), text].filter(Boolean).join("\n\n");
            setDraft(combined);
            await onSaveTranscript(combined);
            setSaveState("saved");
          }
        } catch (err) {
          setAudioError(err.message || "Transcription failed. Check provider settings or paste text below.");
        } finally {
          setTranscribing(false);
        }
      };

      recorder.start(250);
      setElapsed(0);
      setRecording(true);
      timerRef.current = setInterval(() => {
        setElapsed((s) => s + 1);
      }, 1000);
    } catch (err) {
      setAudioError(
        err.name === "NotAllowedError"
          ? "Microphone access was denied. Allow mic permission or paste a transcript below."
          : err.message || "Could not start recording."
      );
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
  };

  if (collapsed) {
    return (
      <div className="flex shrink-0 flex-col items-center rounded-xl border border-line bg-[#f6f6f3] px-2 py-3">
        <button
          type="button"
          onClick={onToggleCollapse}
          title="Expand transcript"
          aria-label="Expand transcript"
          className="rounded-lg p-1.5 text-slate-500 hover:bg-white hover:text-ink cursor-pointer"
        >
          <IconLayoutSidebarLeftExpand size={17} stroke={1.8} />
        </button>
        <span
          className="os-eyebrow mt-4 text-slate-400"
          style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
        >
          Transcript
        </span>
      </div>
    );
  }

  const wordCount = draft.trim() ? draft.trim().split(/\s+/).length : 0;

  return (
    <section
      aria-label="Visit transcript"
      className="flex min-h-0 flex-1 flex-col rounded-xl border border-line bg-[#f6f5f1]"
    >
      {/* Panel header */}
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="os-eyebrow text-slate-500">Transcript</span>
          <span className="text-[11px] text-slate-400">
            {wordCount > 0 ? `${wordCount} words` : "Empty"}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {recording ? (
            <button
              type="button"
              onClick={stopRecording}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[12px] font-semibold text-red-700 transition hover:bg-red-100 cursor-pointer"
            >
              <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />
              <IconPlayerStop size={13} stroke={2.2} />
              <span>Stop · {formatTimer(elapsed)}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={startRecording}
              disabled={disabled || transcribing}
              title="Record audio and transcribe via /api/transcribe"
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-2.5 py-1 text-[12px] font-medium text-ink transition hover:border-[#c7d9fc] hover:text-primary disabled:opacity-50 cursor-pointer"
            >
              {transcribing ? (
                <>
                  <IconLoader2 size={13} stroke={2} className="animate-spin text-primary" />
                  <span>Transcribing...</span>
                </>
              ) : (
                <>
                  <IconMicrophone size={13} stroke={1.9} />
                  <span>Record</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onToggleCollapse}
            title="Collapse transcript"
            aria-label="Collapse transcript"
            className="rounded-lg p-1 text-slate-400 hover:bg-white hover:text-ink cursor-pointer"
          >
            <IconLayoutSidebarLeftCollapse size={16} stroke={1.8} />
          </button>
        </div>
      </div>

      {/* Audio / transcription error */}
      {audioError && (
        <div className="mx-3.5 mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] leading-snug text-red-700">
          <IconAlertCircle size={15} stroke={1.9} className="mt-0.5 shrink-0" />
          <span>{audioError}</span>
        </div>
      )}

      {/* Paste / Edit textarea */}
      <div className="flex min-h-0 flex-1 flex-col p-3.5">
        <textarea
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setSaveState("dirty");
          }}
          onBlur={() => commitTranscript()}
          disabled={disabled}
          placeholder="Record audio above or paste a visit transcript here...&#10;&#10;Example:&#10;Dr. Chen: What brings you in today?&#10;Patient: Cough for ten days, mild wheeze on stairs..."
          aria-label="Visit transcript text"
          className="os-scroll min-h-[260px] w-full flex-1 resize-none rounded-lg border border-transparent bg-transparent p-1 font-mono text-[12.5px] leading-[1.68] text-[#28332f] placeholder:font-sans placeholder:text-slate-400 focus:border-line focus:bg-white focus:p-2.5 focus:outline-none"
        />
      </div>

      {/* Footer status */}
      <div className="flex items-center justify-between border-t border-line px-4 py-2 text-[11.5px] text-slate-400">
        <span>
          {saveState === "saving" && "Saving transcript..."}
          {saveState === "saved" && (
            <span className="inline-flex items-center gap-1 text-success">
              <IconCheck size={13} stroke={2.2} />
              Saved
            </span>
          )}
          {saveState === "dirty" && "Unsaved changes"}
          {saveState === "error" && (
            <span className="text-red-600">Save failed — retry</span>
          )}
          {saveState === "idle" && "Record or paste text · auto-saves on blur"}
        </span>

        {saveState === "dirty" && (
          <button
            type="button"
            onClick={() => commitTranscript()}
            className="inline-flex items-center gap-1 rounded-md border border-line bg-white px-2 py-0.5 text-[11.5px] font-medium text-ink hover:border-sky cursor-pointer"
          >
            <IconDeviceFloppy size={12} stroke={2} />
            <span>Save</span>
          </button>
        )}
      </div>
    </section>
  );
}
