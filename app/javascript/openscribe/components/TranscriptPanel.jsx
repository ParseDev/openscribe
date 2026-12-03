import React, { useEffect, useRef, useState } from "react";
import {
  IconAlertCircle,
  IconCheck,
  IconDeviceFloppy,
  IconLoader2,
  IconMicrophone,
  IconRefresh,
} from "@tabler/icons-react";

export function formatTimer(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const mmss = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}

// Five bars that follow the microphone level.
export function LevelMeter({ level, active, className = "" }) {
  const weights = [0.55, 0.85, 1, 0.8, 0.5];
  return (
    <span aria-hidden="true" className={`inline-flex h-4 items-center gap-[3px] ${className}`}>
      {weights.map((w, i) => (
        <span
          key={i}
          className="w-[3px] rounded-full bg-current transition-[height] duration-100"
          style={{ height: `${active ? Math.max(18, Math.min(100, level * w * 140)) : 18}%` }}
        />
      ))}
    </span>
  );
}

// While a recording streams live: the saved transcript, then words the
// provider has settled (saved within a few seconds), then interim words in
// grey that may still change. Interim words are never saved.
function LiveTranscript({ textRef, saved, final, interim }) {
  const savedText = saved.replace(/\s+$/, "");
  let finalText = final;
  let interimText = interim;
  if (!savedText) {
    finalText = finalText.replace(/^\s+/, "");
    if (!finalText) interimText = interimText.replace(/^\s+/, "");
  } else if (finalText && !/^\s/.test(finalText)) {
    finalText = ` ${finalText}`;
  }
  const empty = !savedText && !finalText && !interimText.trim();
  return (
    <div
      ref={textRef}
      data-testid="live-transcript"
      aria-label="Visit transcript text"
      aria-live="polite"
      className="os-scroll min-h-36 w-full flex-1 overflow-y-auto whitespace-pre-wrap break-words rounded-lg p-2 text-[14px] leading-[1.7] text-[#28332f] md:min-h-52"
    >
      {empty ? (
        <span className="text-slate-500">Listening. Words show up here as you talk.</span>
      ) : (
        <>
          {savedText}
          {finalText && <span data-testid="live-final">{finalText}</span>}
          {interimText && (
            <span data-testid="live-interim" className="text-slate-400">
              {interimText}
            </span>
          )}
        </>
      )}
    </div>
  );
}

export default function TranscriptPanel({
  visit,
  onSaveTranscript,
  disabled,
  recorder,
  live,
  canRecord,
  onStartRecording,
}) {
  const [draft, setDraft] = useState(visit?.transcript || "");
  const [saveState, setSaveState] = useState("idle"); // idle | dirty | saving | saved | error
  const textRef = useRef(null);
  const endRef = useRef(null);

  useEffect(() => {
    setDraft(visit?.transcript || "");
  }, [visit?.transcript]);

  // Keep the newest words in view while the transcript grows.
  useEffect(() => {
    if (!live) return;
    const el = textRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    endRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [live, visit?.transcript, recorder?.live]);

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

  const streaming = Boolean(live && recorder?.streaming);
  const liveFinal = streaming ? recorder.live?.final || "" : "";
  const liveInterim = streaming ? recorder.live?.interim || "" : "";
  const counted = `${draft} ${liveFinal}`.trim();
  const wordCount = counted ? counted.split(/\s+/).length : 0;
  const isEmpty = !draft.trim();
  const status = live ? recorder.status : "idle";
  const uploading = live && recorder.pending > 0;
  const showHero = isEmpty && !live && saveState !== "dirty";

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
        {live && (
          <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-slate-600" role="status">
            {status === "paused" ? (
              "Paused"
            ) : status === "finishing" ? (
              <>
                <IconLoader2 size={13} stroke={2} className="animate-spin text-primary" />
                {streaming ? "Saving the last words" : "Transcribing the last few seconds"}
              </>
            ) : (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />
                {streaming ? "Live: words appear as you talk" : "Text appears every few seconds as you talk"}
              </>
            )}
          </span>
        )}
      </div>

      {live && recorder.error && (
        <div className="mx-3.5 mt-3 flex flex-wrap items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] leading-snug text-red-700">
          <IconAlertCircle size={15} stroke={1.9} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {recorder.error}
            {recorder.errorLink && (
              <>
                {" "}
                <a href={recorder.errorLink.href} className="font-semibold underline">
                  {recorder.errorLink.label}
                </a>
              </>
            )}
            {recorder.failed > 0 && " Audio is kept until it is transcribed."}
          </span>
        </div>
      )}

      {showHero ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
          <button
            type="button"
            onClick={onStartRecording}
            disabled={!canRecord || disabled}
            data-testid="start-recording-hero"
            aria-label="Start recording"
            className="group flex h-24 w-24 items-center justify-center rounded-full bg-primary text-white shadow-[0_10px_30px_-10px_rgba(30,64,175,0.7)] transition hover:bg-primary-hover focus:outline-none focus-visible:ring-4 focus-visible:ring-sky/60 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            <IconMicrophone size={40} stroke={1.8} />
          </button>
          <h3 className="mt-5 text-[19px] font-semibold tracking-[-0.015em] text-ink">Start recording</h3>
          <p className="mt-1.5 max-w-sm text-[13.5px] leading-relaxed text-slate-500">
            The transcript fills in here while you talk. Add the patient whenever it suits you.
          </p>
          {!canRecord && (
            <p className="mt-2 max-w-sm text-[12.5px] text-slate-500">
              Another visit is recording. Finish it first to record here.
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              setSaveState("dirty");
              setTimeout(() => textRef.current?.focus(), 0);
            }}
            className="mt-6 text-[13px] font-medium text-primary underline-offset-4 hover:underline cursor-pointer"
          >
            Or paste a transcript
          </button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col p-3.5">
          {streaming ? (
            <LiveTranscript textRef={textRef} saved={draft} final={liveFinal} interim={liveInterim} />
          ) : (
          <textarea
            ref={textRef}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setSaveState("dirty");
            }}
            onBlur={() => commitTranscript()}
            readOnly={live}
            disabled={disabled || saveState === "saving"}
            placeholder={live ? "Listening. The first words show up after about 20 seconds." : "Paste a visit transcript here."}
            aria-label="Visit transcript text"
            className="os-scroll min-h-36 w-full flex-1 resize-none rounded-lg border border-transparent bg-transparent p-2 text-[14px] leading-[1.7] text-[#28332f] placeholder:text-slate-500 focus:border-line focus:bg-white focus:outline-none md:min-h-52"
          />
          )}
          {uploading && status === "recording" && (
            <div ref={endRef} className="flex items-center gap-2 px-2 pt-1 text-[12px] text-slate-500">
              <IconLoader2 size={13} stroke={2} className="animate-spin text-primary" />
              Adding the latest words
            </div>
          )}
        </div>
      )}

      <div className="flex min-h-9 items-center justify-between border-t border-line px-4 py-2 text-xs text-slate-600">
        <span>
          {live ? (
            recorder.failed > 0 ? (
              <span className="text-red-700">
                {recorder.failed === 1 ? "1 part" : `${recorder.failed} parts`} of the recording still need transcribing.
              </span>
            ) : recorder.notice ? (
              <span data-testid="recorder-notice">{recorder.notice}</span>
            ) : (
              "Editing unlocks when recording stops."
            )
          ) : (
            <>
              {saveState === "saving" && "Saving transcript..."}
              {saveState === "saved" && (
                <span className="inline-flex items-center gap-1 text-success">
                  <IconCheck size={13} stroke={2.2} />
                  Saved
                </span>
              )}
              {saveState === "dirty" && "Unsaved changes"}
              {saveState === "error" && <span className="text-red-700">Could not save transcript.</span>}
              {saveState === "idle" && "Changes save when you leave this field."}
            </>
          )}
        </span>

        {live && recorder.failed > 0 && (
          <button
            type="button"
            onClick={() => recorder.retry()}
            className="inline-flex items-center gap-1 rounded-md border border-line bg-white px-2 py-0.5 text-[11.5px] font-medium text-ink hover:border-sky cursor-pointer"
          >
            <IconRefresh size={12} stroke={2} />
            <span>Retry</span>
          </button>
        )}
        {!live && (saveState === "dirty" || saveState === "error") && draft !== (visit?.transcript || "") && (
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
