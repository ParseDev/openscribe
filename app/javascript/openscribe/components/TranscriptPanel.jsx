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
import { errorLink, transcribeAudio } from "../api";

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
  onTranscribed,
  disabled,
}) {
  const [draft, setDraft] = useState(visit?.transcript || "");
  const [saveState, setSaveState] = useState("idle"); // idle | dirty | saving | saved | error
  const [recording, setRecording] = useState(false);
  const [requestingMic, setRequestingMic] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [audioError, setAudioError] = useState("");
  const [audioErrorLink, setAudioErrorLink] = useState(null);

  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);
  const mounted = useRef(false);

  useEffect(() => {
    setDraft(visit?.transcript || "");
  }, [visit?.transcript]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timerRef.current) clearInterval(timerRef.current);
      if (recorderRef.current) recorderRef.current.onstop = null;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const commitTranscript = async (value = draft) => {
    if (saveState === "saving") return;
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
    setAudioErrorLink(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setAudioError("Audio recording is not supported in this browser. Paste the transcript below instead.");
      return;
    }

    setRequestingMic(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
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

        const type = recorder.mimeType || chunksRef.current[0]?.type || "audio/webm";
        const blob = new Blob(chunksRef.current, { type });
        if (blob.size === 0) return;

        setTranscribing(true);
        try {
          const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
          const res = await transcribeAudio(blob, { visitId: visit.id, filename: `visit.${extension}` });
          if (!mounted.current) return;
          if (res?.text?.trim() && res.transcript) {
            onTranscribed(res.transcript);
            setSaveState("saved");
          } else {
            setAudioError("No speech was transcribed. Try again or paste text below.");
          }
        } catch (err) {
          setAudioError(err.message || "Transcription failed. Check provider settings or paste text below.");
          setAudioErrorLink(errorLink(err.data));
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
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setAudioError(
        err.name === "NotAllowedError"
          ? "Microphone access was denied. Allow mic permission or paste a transcript below."
          : err.message || "Could not start recording."
      );
    } finally {
      if (mounted.current) setRequestingMic(false);
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
  };

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={onToggleCollapse}
        title="Expand transcript"
        aria-label="Expand transcript"
        className="flex shrink-0 items-center gap-2 rounded-xl border border-line bg-[#f6f6f3] px-3 py-2.5 text-slate-600 hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-sky xl:flex-col cursor-pointer"
      >
        <IconLayoutSidebarLeftExpand size={17} stroke={1.8} />
        <span className="os-eyebrow xl:mt-2 xl:rotate-180 xl:[writing-mode:vertical-rl]">
          Transcript
        </span>
      </button>
    );
  }

  const wordCount = draft.trim() ? draft.trim().split(/\s+/).length : 0;

  return (
    <section
      aria-label="Visit transcript"
      className="flex min-h-0 flex-1 flex-col rounded-xl border border-line bg-[#f6f5f1]"
    >

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="os-eyebrow text-slate-500">Transcript</span>
          <span className="text-xs text-slate-500">
            {wordCount > 0 ? `${wordCount} words` : "Empty"}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {recording ? (
            <button
              type="button"
              onClick={stopRecording}
              aria-label="Stop recording"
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
              disabled={disabled || transcribing || requestingMic}
              title="Record audio"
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
                  <span>{requestingMic ? "Waiting for microphone" : "Record"}</span>
                </>
              )}
            </button>
          )}

          {onToggleCollapse && <button
            type="button"
            onClick={onToggleCollapse}
            title="Collapse transcript"
            aria-label="Collapse transcript"
            className="rounded-lg p-1 text-slate-400 hover:bg-white hover:text-ink cursor-pointer"
          >
            <IconLayoutSidebarLeftCollapse size={16} stroke={1.8} />
          </button>}
        </div>
      </div>

      {audioError && (
        <div className="mx-3.5 mt-3 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] leading-snug text-red-700">
          <IconAlertCircle size={15} stroke={1.9} className="mt-0.5 shrink-0" />
          <span>
            {audioError}
            {audioErrorLink && (
              <>
                {" "}
                <a href={audioErrorLink.href} className="font-semibold underline">
                  {audioErrorLink.label}
                </a>
              </>
            )}
          </span>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col p-3.5">
        <textarea
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setSaveState("dirty");
          }}
          onBlur={() => commitTranscript()}
          disabled={disabled || recording || transcribing || requestingMic || saveState === "saving"}
          placeholder="Paste a visit transcript here."
          aria-label="Visit transcript text"
          className="os-scroll min-h-36 w-full flex-1 resize-none rounded-lg border border-transparent bg-transparent p-2 font-mono text-[12.5px] leading-[1.68] text-[#28332f] placeholder:font-sans placeholder:text-slate-500 focus:border-line focus:bg-white focus:outline-none md:min-h-52"
        />
      </div>

      <div className="flex items-center justify-between border-t border-line px-4 py-2 text-xs text-slate-600">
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
            <span className="text-red-700">Could not save transcript.</span>
          )}
          {saveState === "idle" && "Changes save when you leave this field."}
        </span>

        {(saveState === "dirty" || saveState === "error") && (
          <button
            type="button"
            onClick={() => commitTranscript()}
            onMouseDown={(event) => event.preventDefault()}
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
