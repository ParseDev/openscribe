import { useCallback, useEffect, useRef, useState } from "react";
import { errorLink, transcribeAudio } from "./api";
import LiveTranscriber from "./streaming/live";

// Live streaming (Soniox, Deepgram real-time models) sends audio to the
// provider as it is spoken; see streaming/live.js. Everything else records in
// batch mode:
//
// Audio is cut into short, self-contained files so the transcript fills in
// while the visit is still going. Each file is uploaded in order; the server
// appends its text to the visit transcript.
export const SEGMENT_MS = 20000;
// Segments whose loudest moment stays below this RMS level are silence (the
// room went quiet, the clinician stepped out). Speech-to-text models tend to
// invent text for silence, so those segments are not uploaded.
const SILENCE_RMS = 0.004;
const MAX_ATTEMPTS = 3;
const START_TIMEOUT_MS = 10000;
const FALLBACK_NOTICE = "Live transcription isn't available right now, so text will appear every 20 seconds or so.";

function pickMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

function extensionFor(type) {
  if (type.includes("mp4")) return "m4a";
  if (type.includes("ogg")) return "ogg";
  return "webm";
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One recording at a time, bound to a visit.
 *
 * status: idle | starting | recording | paused | finishing
 * start(visitIdOrPromise) asks for the microphone right away (inside the
 * click) and starts capturing once the visit id is known.
 * finish() stops capturing and resolves once every segment is transcribed.
 *
 * When the account's speech-to-text model streams, the recording is live:
 * `live` holds { final, interim } text not saved yet (interim words are
 * shown greyed and never saved). If streaming can't start or keeps failing,
 * the recording carries on in batch mode with one quiet `notice`.
 */
export default function useRecorder({ onTranscript, streaming: canStream = false } = {}) {
  const [status, setStatus] = useState("idle");
  const [visitId, setVisitId] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [pending, setPending] = useState(0);
  const [failed, setFailed] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setErrorText] = useState("");
  const [errorHref, setErrorHref] = useState(null);
  const [streaming, setStreaming] = useState(false);
  const [live, setLive] = useState({ final: "", interim: "" });
  const [notice, setNotice] = useState("");

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;
  const canStreamRef = useRef(canStream);
  canStreamRef.current = canStream;

  const r = useRef({
    mode: "idle", // idle | recording | paused | stopping
    stream: null,
    recorder: null,
    segmentTimer: null,
    tick: null,
    visitId: null,
    queue: Promise.resolve(),
    pending: 0,
    failed: [],
    peak: 0,
    audioContext: null,
    source: null,
    live: null,
    meterFrame: null,
    wakeLock: null,
    stopped: null,
  }).current;

  const setError = useCallback((message, link = null) => {
    setErrorText(message);
    setErrorHref(message ? link : null);
  }, []);

  const upload = useCallback(async (blob, id) => {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      try {
        const res = await transcribeAudio(blob, { visitId: id, filename: `visit.${extensionFor(blob.type)}` });
        if (res?.transcript != null) onTranscriptRef.current?.(id, res.transcript);
        return true;
      } catch (err) {
        // Only network failures and server errors are worth another try.
        const retryable = !err.status || err.status >= 500;
        if (attempt === MAX_ATTEMPTS || !retryable) {
          setError(err.message || "Part of the recording could not be transcribed.", errorLink(err.data));
          return false;
        }
        await sleep(1000 * attempt);
      }
    }
    return false;
  }, [setError]);

  const enqueue = useCallback((blob, id) => {
    r.pending += 1;
    setPending(r.pending);
    r.queue = r.queue.then(async () => {
      const ok = await upload(blob, id);
      if (!ok) {
        r.failed.push({ blob, id });
        setFailed(r.failed.length);
      }
      r.pending -= 1;
      setPending(r.pending);
    });
    return r.queue;
  }, [r, upload]);

  const stopMeter = useCallback(() => {
    if (r.meterFrame) cancelAnimationFrame(r.meterFrame);
    r.meterFrame = null;
    r.audioContext?.close().catch(() => {});
    r.audioContext = null;
    r.source = null;
    setLevel(0);
  }, [r]);

  const startMeter = useCallback((stream) => {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) {
      r.peak = 1; // No meter: never treat a segment as silent.
      return;
    }
    const ctx = new Context();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    const source = ctx.createMediaStreamSource(stream);
    source.connect(analyser);
    r.audioContext = ctx;
    r.source = source;
    const samples = new Float32Array(analyser.fftSize);
    let lastPaint = 0;
    const frame = (now) => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
      const rms = Math.sqrt(sum / samples.length);
      if (r.mode === "recording") r.peak = Math.max(r.peak, rms);
      if (now - lastPaint > 90) {
        lastPaint = now;
        setLevel(Math.min(1, rms * 9));
      }
      r.meterFrame = requestAnimationFrame(frame);
    };
    r.meterFrame = requestAnimationFrame(frame);
  }, [r]);

  const startSegment = useCallback(() => {
    const mimeType = pickMimeType();
    const recorder = mimeType ? new MediaRecorder(r.stream, { mimeType }) : new MediaRecorder(r.stream);
    const chunks = [];
    r.recorder = recorder;
    r.peak = r.audioContext ? 0 : 1;
    recorder.ondataavailable = (event) => {
      if (event.data?.size > 0) chunks.push(event.data);
    };
    recorder.onstop = () => {
      clearTimeout(r.segmentTimer);
      const type = recorder.mimeType || chunks[0]?.type || "audio/webm";
      const blob = new Blob(chunks, { type });
      if (blob.size > 0 && r.peak >= SILENCE_RMS) enqueue(blob, r.visitId);
      if (r.mode === "recording") {
        startSegment();
      } else {
        r.recorder = null;
        r.stopped?.();
        r.stopped = null;
      }
    };
    recorder.start(1000);
    r.segmentTimer = setTimeout(() => {
      if (recorder.state !== "inactive") recorder.stop();
    }, SEGMENT_MS);
  }, [r, enqueue]);

  // Stops the current segment; resolves after its audio has been queued.
  const stopSegment = useCallback(() => new Promise((resolve) => {
    clearTimeout(r.segmentTimer);
    if (!r.recorder || r.recorder.state === "inactive") {
      r.recorder = null;
      resolve();
      return;
    }
    r.stopped = resolve;
    r.recorder.stop();
  }), [r]);

  const startTicking = useCallback(() => {
    clearInterval(r.tick);
    r.tick = setInterval(() => setElapsed((s) => s + 1), 1000);
  }, [r]);

  const releaseDevices = useCallback(() => {
    clearInterval(r.tick);
    r.tick = null;
    stopMeter();
    r.stream?.getTracks().forEach((track) => track.stop());
    r.stream = null;
    r.wakeLock?.release().catch(() => {});
    r.wakeLock = null;
  }, [r, stopMeter]);

  // Streaming failed for good in the middle of a recording: transcribe the
  // audio buffered since the drop and record the rest in batch mode.
  const fallBack = useCallback((audio) => {
    r.live = null;
    setStreaming(false);
    setLive({ final: "", interim: "" });
    setNotice(FALLBACK_NOTICE);
    if (audio && r.visitId) enqueue(audio, r.visitId);
    if (r.mode === "recording" && r.stream) startSegment();
  }, [r, enqueue, startSegment]);

  // Resolves true when the recording streams live, false for batch mode.
  const startLive = useCallback(async (id) => {
    if (!canStreamRef.current || !r.audioContext || !r.source) return false;
    const transcriber = new LiveTranscriber({
      visitId: id,
      context: r.audioContext,
      source: r.source,
      onText: (text) => setLive(text),
      onTranscript: (visit, transcript) => onTranscriptRef.current?.(visit, transcript),
      onError: (message, count) => {
        setError(message);
        setFailed(r.failed.length + count);
      },
      onFallback: (audio) => {
        if (r.live === transcriber) fallBack(audio);
      },
    });
    r.live = transcriber;
    try {
      await Promise.race([
        transcriber.start(),
        sleep(START_TIMEOUT_MS).then(() => { throw new Error("Live transcription took too long to start."); }),
      ]);
      setStreaming(true);
      return true;
    } catch (err) {
      // Audio captured while connecting goes to the batch transcriber.
      const audio = transcriber.state === "done" ? null : transcriber.takeBufferedWav();
      transcriber.dispose();
      r.live = null;
      if (audio) enqueue(audio, id);
      if (!err?.quiet) setNotice(FALLBACK_NOTICE);
      return false;
    }
  }, [r, enqueue, fallBack, setError]);

  const start = useCallback(async (visit) => {
    if (r.mode !== "idle") return { ok: false, error: "" };
    setError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      return { ok: false, error: "This browser can't record audio. Paste the transcript instead." };
    }
    r.mode = "starting";
    setStatus("starting");
    setElapsed(0);
    try {
      // Ask for the microphone before awaiting anything else so the request
      // stays tied to the click that started the visit.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      r.stream = stream;
      const id = await visit;
      if (r.mode !== "starting" || !id) {
        releaseDevices();
        if (r.mode === "starting") {
          r.mode = "idle";
          setStatus("idle");
        }
        return { ok: false, error: "" };
      }
      r.visitId = id;
      setVisitId(id);
      setNotice("");
      setLive({ final: "", interim: "" });
      startMeter(stream);
      const streamingOk = await startLive(id);
      if (r.mode !== "starting") {
        r.live?.dispose();
        r.live = null;
        releaseDevices();
        return { ok: false, error: "" };
      }
      r.mode = "recording";
      if (!streamingOk) startSegment();
      startTicking();
      setStatus("recording");
      navigator.wakeLock?.request("screen").then((lock) => { r.wakeLock = lock; }).catch(() => {});
      return { ok: true, error: "" };
    } catch (err) {
      releaseDevices();
      r.mode = "idle";
      r.visitId = null;
      setVisitId(null);
      setStatus("idle");
      return {
        ok: false,
        error: err?.name === "NotAllowedError"
          ? "Microphone access is blocked. Allow it in the browser's site settings, or paste the transcript."
          : err?.message || "Could not start recording.",
      };
    }
  }, [r, releaseDevices, setError, startLive, startMeter, startSegment, startTicking]);

  const pause = useCallback(async () => {
    if (r.mode !== "recording") return;
    r.mode = "paused";
    clearInterval(r.tick);
    setStatus("paused");
    if (r.live) r.live.pause();
    else await stopSegment();
  }, [r, stopSegment]);

  const resume = useCallback(() => {
    if (r.mode !== "paused" || !r.stream) return;
    r.mode = "recording";
    if (r.live) r.live.resume();
    else startSegment();
    startTicking();
    setStatus("recording");
  }, [r, startSegment, startTicking]);

  // Stops recording and waits until every segment has been transcribed.
  const finish = useCallback(async () => {
    if (r.mode === "idle" || r.mode === "stopping") return { visitId: null, failed: r.failed.length };
    const id = r.visitId;
    if (r.mode === "starting") {
      r.mode = "idle";
      setStatus("idle");
      return { visitId: null, failed: 0 };
    }
    r.mode = "stopping";
    setStatus("finishing");
    if (r.live) {
      // Waits for the provider's last final words and saves them.
      const transcriber = r.live;
      const { audio } = await transcriber.finish();
      if (audio) enqueue(audio, id);
      r.liveFailed = transcriber.failedChunks.length ? transcriber : null;
      r.live = null;
    }
    await stopSegment();
    releaseDevices();
    await r.queue;
    setStreaming(false);
    setLive({ final: "", interim: "" });
    r.mode = "idle";
    r.visitId = null;
    setVisitId(null);
    setStatus("idle");
    const liveFailed = r.liveFailed?.failedChunks.length || 0;
    return { visitId: id, failed: r.failed.filter((f) => f.id === id).length + liveFailed };
  }, [r, enqueue, releaseDevices, stopSegment]);

  // Re-sends segments whose upload failed.
  const retry = useCallback(async () => {
    const items = r.failed.splice(0);
    setFailed(0);
    setError("");
    const transcriber = r.live || r.liveFailed;
    const liveLeft = transcriber ? await transcriber.retry() : 0;
    if (!liveLeft && r.liveFailed) r.liveFailed = null;
    await Promise.all(items.map(({ blob, id }) => enqueue(blob, id)));
    setFailed(r.failed.length + liveLeft);
    return r.failed.length === 0 && liveLeft === 0;
  }, [r, enqueue, setError]);

  // Warn before leaving while audio is still being captured or uploaded.
  useEffect(() => {
    const busy = status !== "idle" || pending > 0 || failed > 0;
    if (!busy) return undefined;
    const onBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [status, pending, failed]);

  useEffect(() => () => {
    r.mode = "idle";
    r.live?.dispose();
    r.live = null;
    if (r.recorder) r.recorder.onstop = null;
    clearTimeout(r.segmentTimer);
    releaseDevices();
  }, [r, releaseDevices]);

  return {
    status,
    active: status !== "idle",
    visitId,
    elapsed,
    pending,
    failed,
    level,
    error,
    errorLink: errorHref,
    clearError: () => setError(""),
    streaming,
    live,
    notice,
    start,
    pause,
    resume,
    finish,
    retry,
  };
}
