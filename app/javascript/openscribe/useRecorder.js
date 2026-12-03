import { useCallback, useEffect, useRef, useState } from "react";
import { appendLiveTranscript, errorLink, startLiveTranscription, transcribeAudio } from "./api";

// Two ways to fill the transcript while the visit runs:
//
// Live: when the speech-to-text provider has a live API (Soniox), the browser
// streams audio straight to it over a WebSocket with a short-lived key, shows
// words as they are recognized, and posts the finalized text to the visit
// every few seconds.
//
// Segments (fallback, and for every other provider): audio is cut into short,
// self-contained files. Each file is uploaded in order; the server appends
// its text to the visit transcript. A live stream that drops mid-visit
// continues this way.
export const SEGMENT_MS = 20000;
const LIVE_FLUSH_MS = 3000;
const LIVE_KEEPALIVE_MS = 10000;
const LIVE_FINISH_TIMEOUT_MS = 15000;
// Segments whose loudest moment stays below this RMS level are silence (the
// room went quiet, the clinician stepped out). Speech-to-text models tend to
// invent text for silence, so those segments are not uploaded.
const SILENCE_RMS = 0.004;
const MAX_ATTEMPTS = 3;

function pickMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

// Live providers detect the container from the stream header (WebM/Ogg).
function pickLiveMimeType() {
  if (typeof MediaRecorder === "undefined" || typeof WebSocket === "undefined") return "";
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

// Soniox control tokens such as <end> and <fin> are not speech.
const CONTROL_TOKEN = /^<[a-z]+>$/;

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
 */
export default function useRecorder({ onTranscript } = {}) {
  const [status, setStatus] = useState("idle");
  const [visitId, setVisitId] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [pending, setPending] = useState(0);
  const [failed, setFailed] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setErrorText] = useState("");
  const [errorHref, setErrorHref] = useState(null);
  const [failedVisitIds, setFailedVisitIds] = useState([]);
  // Live mode: words recognized but not yet saved to the visit.
  const [liveMode, setLiveMode] = useState(false);
  const [liveText, setLiveText] = useState({ final: "", partial: "", first: true });

  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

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
    meterFrame: null,
    wakeLock: null,
    stopped: null,
    live: null,
  }).current;

  const setError = useCallback((message, link = null) => {
    r.lastError = message;
    r.lastErrorLink = message ? link : null;
    setErrorText(message);
    setErrorHref(message ? link : null);
  }, [r]);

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

  const publishFailed = useCallback(() => {
    setFailed(r.failed.length);
    setFailedVisitIds([...new Set(r.failed.map((item) => item.id))]);
  }, [r]);

  const enqueue = useCallback((blob, id) => {
    r.pending += 1;
    setPending(r.pending);
    r.queue = r.queue.then(async () => {
      const ok = await upload(blob, id);
      if (!ok) {
        r.failed.push({ blob, id });
        publishFailed();
      }
      r.pending -= 1;
      setPending(r.pending);
    });
    return r.queue;
  }, [r, upload, publishFailed]);

  const stopMeter = useCallback(() => {
    if (r.meterFrame) cancelAnimationFrame(r.meterFrame);
    r.meterFrame = null;
    r.audioContext?.close().catch(() => {});
    r.audioContext = null;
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
    ctx.createMediaStreamSource(stream).connect(analyser);
    r.audioContext = ctx;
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


  // ---- Live mode ------------------------------------------------------

  const showLive = useCallback(() => {
    const L = r.live;
    if (!L) {
      setLiveText({ final: "", partial: "", first: true });
      return;
    }
    setLiveText({ final: L.inflight + L.pending, partial: L.partial, first: L.first });
  }, [r]);

  // Saves finalized words to the visit and reports streamed audio. One request
  // at a time; failed text stays queued for the next attempt.
  const flushLive = useCallback((L) => {
    if (L.flushing) return L.flushing;
    if (!L.pending && L.audioSeconds <= L.reportedSeconds) return Promise.resolve(true);
    const text = L.pending;
    const audioSeconds = L.audioSeconds;
    L.pending = "";
    L.inflight = text;
    L.flushing = appendLiveTranscript(L.visitId, L.session.id, {
      text, audio_seconds: audioSeconds, separate: L.first && Boolean(text),
    })
      .then((res) => {
        if (text) L.first = false;
        L.reportedSeconds = audioSeconds;
        L.inflight = "";
        if (res?.transcript != null) onTranscriptRef.current?.(L.visitId, res.transcript);
        return true;
      })
      .catch((err) => {
        L.inflight = "";
        if (err.status === 402) {
          // Text sent with a 402 was saved; the account can't stream more.
          if (err.data?.transcript != null) onTranscriptRef.current?.(L.visitId, err.data.transcript);
          if (text) L.first = false;
          L.reportedSeconds = audioSeconds;
          setError(err.message, errorLink(err.data));
          L.blocked = true;
          // Stop streaming; the rest is recorded in segments and kept until
          // it can be transcribed.
          setTimeout(() => { if (r.live === L) r.onLiveLost?.(L); }, 0);
          return false;
        }
        L.pending = text + L.pending;
        if (err.status && err.status < 500) setError(err.message || "Could not save the live transcript.");
        return false;
      })
      .finally(() => {
        L.flushing = null;
        showLive();
      });
    showLive();
    return L.flushing;
  }, [r, setError, showLive]);

  const onLiveMessage = useCallback((L, message) => {
    if (message.error_code) {
      L.providerError = message.error_message || "The live transcription stopped.";
      return;
    }
    let partial = "";
    for (const token of message.tokens || []) {
      if (typeof token.text !== "string" || CONTROL_TOKEN.test(token.text)) continue;
      if (token.translation_status === "translation") continue;
      if (!token.is_final) {
        partial += token.text;
        continue;
      }
      let text = token.text;
      if (token.speaker && token.speaker !== L.speaker) {
        L.speaker = token.speaker;
        text = `${L.anyText ? "\n" : ""}Speaker ${token.speaker}: ${text.replace(/^\s+/, "")}`;
      } else if (!L.anyText) {
        text = text.replace(/^\s+/, "");
      }
      L.anyText = true;
      L.pending += text;
    }
    L.partial = partial;
    if (typeof message.final_audio_proc_ms === "number") {
      L.audioSeconds = Math.max(L.audioSeconds, message.final_audio_proc_ms / 1000);
    }
    if (message.finished) {
      L.finished = true;
      L.resolveFinished();
    }
    showLive();
  }, [showLive]);

  const closeLive = useCallback((L) => {
    clearInterval(L.flushTimer);
    clearInterval(L.keepalive);
    if (L.recorder) {
      L.recorder.ondataavailable = null;
      if (L.recorder.state !== "inactive") L.recorder.stop();
    }
    if (L.ws && L.ws.readyState <= 1) L.ws.close();
    L.closed = true;
  }, []);

  // Opens the live stream. Resolves true when audio is flowing to the
  // provider, false to record in segments instead; throws on a 402.
  const startLive = useCallback(async (id) => {
    const mimeType = pickLiveMimeType();
    if (!mimeType) return false;
    let session;
    try {
      session = await startLiveTranscription(id);
    } catch (err) {
      if (err.status === 402) throw err;
      return false;
    }
    if (!session?.url || !session?.api_key) return false;

    const L = {
      visitId: id, session, ws: null, recorder: null, pending: "", inflight: "", partial: "",
      first: true, anyText: false, speaker: null, audioSeconds: 0, reportedSeconds: 0,
      flushing: null, finished: false, closed: false, blocked: false, providerError: null,
      outbox: [], open: false,
    };
    L.finishedPromise = new Promise((resolve) => { L.resolveFinished = resolve; });

    const opened = await new Promise((resolve) => {
      let ws;
      try {
        ws = new WebSocket(session.url, ["soniox-api-key", session.api_key]);
      } catch {
        resolve(false);
        return;
      }
      L.ws = ws;
      const timer = setTimeout(() => resolve(false), 8000);
      ws.onopen = () => {
        clearTimeout(timer);
        ws.send(JSON.stringify(session.config || { model: session.model, audio_format: "auto" }));
        L.open = true;
        resolve(true);
      };
      ws.onerror = () => {
        clearTimeout(timer);
        resolve(false);
      };
      ws.onmessage = (event) => {
        try {
          onLiveMessage(L, JSON.parse(event.data));
        } catch {
          // Ignore frames that are not JSON.
        }
      };
      ws.onclose = () => {
        L.open = false;
        L.resolveFinished();
        // The stream dropped while the visit is still recording: keep what
        // was heard and continue in segments.
        if (r.live === L && !L.closed && (r.mode === "recording" || r.mode === "paused")) {
          r.onLiveLost?.(L);
        }
      };
    });
    if (!opened) {
      L.closed = true;
      if (L.ws && L.ws.readyState <= 1) L.ws.close();
      return false;
    }

    const recorder = new MediaRecorder(r.stream, { mimeType });
    recorder.ondataavailable = (event) => {
      if (event.data?.size > 0 && L.ws?.readyState === WebSocket.OPEN) L.ws.send(event.data);
    };
    recorder.start(250);
    L.recorder = recorder;
    L.flushTimer = setInterval(() => flushLive(L), LIVE_FLUSH_MS);
    r.live = L;
    setLiveMode(true);
    showLive();
    return true;
  }, [r, flushLive, onLiveMessage, showLive]);

  // Ends the live stream: last audio, the provider's final words, last save.
  const finishLive = useCallback(async (L) => {
    if (L.recorder && L.recorder.state !== "inactive") {
      await new Promise((resolve) => {
        L.recorder.onstop = resolve;
        L.recorder.stop();
      });
    }
    clearInterval(L.keepalive);
    if (L.ws?.readyState === WebSocket.OPEN) {
      L.ws.send("");
      await Promise.race([L.finishedPromise, sleep(LIVE_FINISH_TIMEOUT_MS)]);
    }
    if (!L.finished && L.partial) {
      L.pending += L.partial;
      L.partial = "";
    }
    clearInterval(L.flushTimer);
    for (let attempt = 0; attempt < 3 && !L.blocked; attempt += 1) {
      await flushLive(L);
      if (!L.pending && !L.flushing) break;
      await sleep(1000 * (attempt + 1));
    }
    const saved = !L.pending;
    closeLive(L);
    if (!saved) setError("The last words of the live transcript could not be saved.");
    return saved;
  }, [closeLive, flushLive, setError]);

  const startTicking = useCallback(() => {
    clearInterval(r.tick);
    r.tick = setInterval(() => setElapsed((s) => s + 1), 1000);
  }, [r]);

  const releaseDevices = useCallback(() => {
    if (r.live) {
      closeLive(r.live);
      r.live = null;
      setLiveMode(false);
      setLiveText({ final: "", partial: "", first: true });
    }
    clearInterval(r.tick);
    r.tick = null;
    stopMeter();
    r.stream?.getTracks().forEach((track) => track.stop());
    r.stream = null;
    r.wakeLock?.release().catch(() => {});
    r.wakeLock = null;
  }, [r, stopMeter, closeLive]);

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
      startMeter(stream);
      let live = false;
      try {
        live = await startLive(id);
      } catch (err) {
        // Out of credit: nothing can be transcribed, so don't record.
        releaseDevices();
        r.mode = "idle";
        r.visitId = null;
        setVisitId(null);
        setStatus("idle");
        return { ok: false, error: err.message || "You are out of credits.", link: errorLink(err.data) };
      }
      if (r.mode !== "starting") {
        releaseDevices();
        return { ok: false, error: "" };
      }
      r.mode = "recording";
      if (!live) startSegment();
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
    const L = r.live;
    if (L) {
      if (L.recorder?.state === "recording") L.recorder.pause();
      // The provider closes a stream that hears nothing for 20 seconds.
      L.keepalive = setInterval(() => {
        if (L.ws?.readyState === WebSocket.OPEN) L.ws.send(JSON.stringify({ type: "keepalive" }));
      }, LIVE_KEEPALIVE_MS);
      return;
    }
    await stopSegment();
  }, [r, stopSegment]);

  const resume = useCallback(() => {
    if (r.mode !== "paused" || !r.stream) return;
    r.mode = "recording";
    const L = r.live;
    if (L) {
      clearInterval(L.keepalive);
      if (L.recorder?.state === "paused") L.recorder.resume();
    } else {
      startSegment();
    }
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
    let liveSaved = true;
    if (r.live) liveSaved = await finishLive(r.live);
    await stopSegment();
    releaseDevices();
    await r.queue;
    r.mode = "idle";
    r.visitId = null;
    setVisitId(null);
    setStatus("idle");
    return {
      visitId: id,
      failed: r.failed.filter((f) => f.id === id).length + (liveSaved ? 0 : 1),
      error: r.lastError,
      link: r.lastErrorLink,
    };
  }, [r, finishLive, releaseDevices, stopSegment]);

  // Re-sends segments whose upload failed.
  const retry = useCallback(async () => {
    const items = r.failed.splice(0);
    publishFailed();
    setError("");
    await Promise.all(items.map(({ blob, id }) => enqueue(blob, id)));
    return r.failed.length === 0;
  }, [r, enqueue, publishFailed, setError]);

  // A live stream that drops mid-visit: keep its words, record in segments.
  r.onLiveLost = (L) => {
    L.pending += L.partial;
    L.partial = "";
    flushLive(L).finally(() => closeLive(L));
    r.live = null;
    setLiveMode(false);
    if (L.providerError && !L.blocked) setError(`${L.providerError} Recording continues in segments.`);
    if (r.mode === "recording") startSegment();
    showLive();
  };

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
    failedVisitIds,
    level,
    liveMode,
    liveText,
    error,
    errorLink: errorHref,
    clearError: () => setError(""),
    start,
    pause,
    resume,
    finish,
    retry,
  };
}
