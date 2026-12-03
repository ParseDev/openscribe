import { createStreamSession, finishStreamSession, postTranscriptChunk } from "../api";
import deepgramAdapter from "./deepgram";
import sonioxAdapter from "./soniox";
// Served as its own file: worklets load under script-src 'self', and an
// inlined data: URL would be refused by the CSP.
import workletUrl from "./pcm-worklet.js?url&no-inline";

// Live speech-to-text for one recording.
//
// The server mints a short-lived provider credential (POST
// /api/transcriptions/stream_session); the browser opens the provider
// WebSocket with it and streams 16 kHz PCM16 from an AudioWorklet. Final text
// is saved to the visit every few seconds (POST
// /api/visits/:id/transcript_chunks); interim words are only shown.
//
// When the socket drops or the provider ends the session, a fresh session is
// minted and audio is buffered meanwhile. When that keeps failing, the
// buffered audio is handed back as a WAV file and the recorder carries on in
// batch mode.

const ADAPTERS = { soniox: sonioxAdapter, deepgram: deepgramAdapter };
const CHUNK_MS = 3000;
const CONNECT_TIMEOUT_MS = 8000;
const FINISH_TIMEOUT_MS = 10000;
const RECONNECT_ATTEMPTS = 5;
const MAX_BUFFER_SECONDS = 300;
const CHUNK_ATTEMPTS = 6;
// Long stretches of silence are not streamed (providers bill audio seconds
// and invent words for room noise); a keepalive holds the socket instead.
const SILENCE_RMS = 0.004;
const SILENCE_SKIP_MS = 8000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class StreamingUnavailable extends Error {
  constructor(message, { quiet = false } = {}) {
    super(message);
    this.quiet = quiet;
  }
}

export default class LiveTranscriber {
  constructor({ visitId, language, context, source, onText, onTranscript, onError, onFallback }) {
    this.visitId = visitId;
    this.language = language;
    this.context = context;
    this.source = source;
    this.onText = onText || (() => {});
    this.onTranscript = onTranscript || (() => {});
    this.onError = onError || (() => {});
    this.onFallback = onFallback || (() => {});

    this.state = "idle"; // idle | connecting | live | reconnecting | paused | finishing | done | failed
    this.paused = false;
    this.session = null;
    this.ws = null;
    this.adapter = null;
    this.buffer = [];
    this.bufferedSamples = 0;
    this.sampleRate = 16000;
    this.quietSince = null;
    this.lastSentAt = 0;

    this.speakers = new Map();
    this.lastSpeaker = null;
    this.pending = "";
    this.inflight = [];
    this.interim = "";
    this.failedChunks = [];
    this.queue = Promise.resolve();
    this.sessionsToFinish = [];
    this.everConnected = false;
  }

  // Resolves once the first socket is open. Throws StreamingUnavailable when
  // live streaming can't start (the caller records in batch mode instead).
  async start() {
    if (!this.context?.audioWorklet || typeof WebSocket === "undefined") {
      throw new StreamingUnavailable("This browser can't stream audio.", { quiet: true });
    }
    await this.context.audioWorklet.addModule(workletUrl);
    this.node = new AudioWorkletNode(this.context, "openscribe-pcm", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      processorOptions: { targetRate: this.sampleRate },
    });
    this.node.port.onmessage = (event) => this.handleFrame(event.data);
    this.source.connect(this.node);
    this.context.resume?.().catch(() => {});
    this.state = "connecting";
    await this.connect({ continues: false });
    this.everConnected = true;
    this.flushTimer = setInterval(() => this.flushText(false), CHUNK_MS);
  }

  // Mints a session and opens its socket.
  async connect({ continues }) {
    let info;
    try {
      info = await createStreamSession(this.visitId, this.language);
    } catch (err) {
      const quiet = err?.status === 422 && err?.data?.streaming === false;
      throw new StreamingUnavailable(err?.message || "Live transcription is unavailable.", { quiet });
    }
    const make = ADAPTERS[info?.provider];
    if (!make || !info.ws_url) throw new StreamingUnavailable("Live transcription is unavailable.");
    this.sampleRate = info.sample_rate || this.sampleRate;
    const adapter = make(info);
    const session = {
      id: info.session_id,
      provider: info.provider,
      keepaliveMs: Math.min(info.keepalive_ms || 5000, 4000),
      acked: 0,
      sentSamples: 0,
      continues,
      finished: false,
    };

    const ws = await new Promise((resolve, reject) => {
      let socket;
      try {
        socket = new WebSocket(info.ws_url, info.protocols || []);
      } catch (err) {
        reject(new StreamingUnavailable(err?.message || "Could not open the live connection."));
        return;
      }
      socket.binaryType = "arraybuffer";
      const timer = setTimeout(() => {
        socket.close();
        reject(new StreamingUnavailable("The live connection timed out."));
      }, CONNECT_TIMEOUT_MS);
      socket.onopen = () => {
        clearTimeout(timer);
        resolve(socket);
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new StreamingUnavailable("Could not open the live connection."));
      };
      socket.onclose = () => {
        clearTimeout(timer);
        reject(new StreamingUnavailable("The live connection closed."));
      };
    }).catch((err) => {
      // The session was minted but never used: close it at zero seconds.
      finishStreamSession(session.id, 0).catch(() => {});
      throw err;
    });

    if (![ "connecting", "reconnecting" ].includes(this.state)) {
      // finish() or dispose() ran while the socket was opening.
      ws.onclose = null;
      ws.close();
      finishStreamSession(session.id, 0).catch(() => {});
      throw new StreamingUnavailable("Recording stopped.", { quiet: true });
    }
    this.session = session;
    this.adapter = adapter;
    this.ws = ws;
    ws.onmessage = (event) => this.handleMessage(session, event.data);
    ws.onerror = () => {};
    ws.onclose = () => this.handleClose(session, ws);
    adapter.opened(ws);
    this.state = this.paused ? "paused" : "live";
    this.lastSentAt = Date.now();
    clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = setInterval(() => this.keepalive(), session.keepaliveMs);
    this.drainBuffer();
    if (this.paused) this.send(adapter.finalize());
  }

  // ---- audio ---------------------------------------------------------------

  handleFrame(buffer) {
    if (this.paused || this.state === "done" || this.state === "failed") return;
    const frame = new Int16Array(buffer);
    if (this.isQuiet(frame)) return;
    if (this.state === "live" && this.buffer.length === 0) {
      this.sendAudio(frame);
    } else {
      this.buffer.push(frame);
      this.bufferedSamples += frame.length;
      while (this.bufferedSamples > MAX_BUFFER_SECONDS * this.sampleRate && this.buffer.length > 1) {
        this.bufferedSamples -= this.buffer.shift().length;
      }
    }
  }

  isQuiet(frame) {
    let sum = 0;
    for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / Math.max(1, frame.length)) / 32768;
    const now = Date.now();
    if (rms >= SILENCE_RMS) {
      this.quietSince = null;
      return false;
    }
    if (this.quietSince == null) this.quietSince = now;
    return now - this.quietSince > SILENCE_SKIP_MS;
  }

  sendAudio(frame) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(frame.buffer);
    this.session.sentSamples += frame.length;
    this.lastSentAt = Date.now();
    return true;
  }

  drainBuffer() {
    while (this.buffer.length && this.ws?.readyState === WebSocket.OPEN) {
      const frame = this.buffer.shift();
      this.bufferedSamples -= frame.length;
      this.sendAudio(frame);
    }
  }

  send(message) {
    if (message == null || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(message);
  }

  keepalive() {
    if (Date.now() - this.lastSentAt < this.session.keepaliveMs - 200) return;
    this.send(this.adapter.keepalive());
    this.lastSentAt = Date.now();
  }

  pause() {
    this.paused = true;
    this.node?.port.postMessage({ type: "flush" });
    if (this.state === "live") {
      this.state = "paused";
      // Let in-flight frames land, then settle the words heard so far.
      setTimeout(() => this.send(this.adapter?.finalize()), 150);
    }
  }

  resume() {
    this.paused = false;
    this.quietSince = null;
    if (this.state === "paused") this.state = "live";
  }

  // ---- provider messages ---------------------------------------------------

  handleMessage(session, raw) {
    if (session !== this.session || typeof raw !== "string") return;
    const result = this.adapter.parse(raw);
    if (result.error) {
      this.lastError = result.error;
      return; // The provider closes the socket next; handleClose reconnects.
    }
    if (result.finals.length) this.appendFinal(result.finals);
    if (result.interim) this.setInterim(result.interim);
    if (result.finished) {
      session.finished = true;
      this.finishedResolve?.();
    }
    this.emitText();
  }

  label(speaker) {
    const key = speaker ?? "1";
    if (!this.speakers.has(key)) this.speakers.set(key, this.speakers.size + 1);
    return this.speakers.get(key);
  }

  appendFinal(pieces) {
    for (const piece of pieces) {
      const label = this.label(piece.speaker);
      if (label !== this.lastSpeaker) {
        this.pending += `\nSpeaker ${label}: ${piece.text.trimStart()}`;
        this.lastSpeaker = label;
      } else {
        this.pending += piece.text;
      }
    }
  }

  setInterim(pieces) {
    let text = "";
    let speaker = this.lastSpeaker;
    for (const piece of pieces) {
      const label = this.speakers.get(piece.speaker ?? "1") ?? this.speakers.size + 1;
      if (label !== speaker) {
        text += `\nSpeaker ${label}: ${piece.text.trimStart()}`;
        speaker = label;
      } else {
        text += piece.text;
      }
    }
    this.interim = text;
  }

  // Words still on screen as interim when a socket drops are kept: they are
  // what the clinician saw, and the next session starts from new audio.
  promoteInterim() {
    if (!this.interim.trim()) return;
    const text = this.interim;
    this.interim = "";
    const match = text.match(/^\nSpeaker (\d+): /);
    if (match) {
      this.lastSpeaker = Number(match[1]);
    }
    this.pending += text;
  }

  emitText() {
    this.onText({ final: this.inflight.map((c) => c.text).join("") + this.pending, interim: this.interim });
  }

  // ---- saving --------------------------------------------------------------

  // Sends the settled text as a chunk. Unless forced, the last partial word
  // stays behind (Soniox can split a word across two responses).
  flushText(force) {
    if (!this.session) return;
    let text = this.pending;
    if (!force) {
      const cut = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"));
      if (cut <= 0) return;
      text = text.slice(0, cut);
    }
    if (!text.trim()) return;
    this.pending = this.pending.slice(text.length);
    const chunk = { session: this.session, text };
    this.inflight.push(chunk);
    this.queue = this.queue.then(() => this.postChunk(chunk));
    this.emitText();
  }

  // Chunks go out one at a time; seq is taken when sending so that a chunk
  // that failed for good doesn't leave a gap the server would refuse.
  async postChunk(chunk) {
    const { session } = chunk;
    for (let attempt = 1; attempt <= CHUNK_ATTEMPTS; attempt += 1) {
      try {
        const seq = session.acked + 1;
        const res = await postTranscriptChunk(this.visitId, {
          sessionId: session.id,
          seq,
          text: chunk.text,
          continues: session.continues,
        });
        session.acked = seq;
        this.settle(chunk);
        if (res?.transcript != null) this.onTranscript(this.visitId, res.transcript);
        return true;
      } catch (err) {
        const status = err?.status;
        if (status === 409 && Number.isInteger(err?.data?.expected_seq)) session.acked = err.data.expected_seq - 1;
        const retryable = !status || status >= 500 || status === 429 || status === 409;
        if (!retryable || attempt === CHUNK_ATTEMPTS) {
          this.settle(chunk);
          this.failedChunks.push(chunk);
          this.onError(err?.message || "Part of the live transcript could not be saved.", this.failedChunks.length);
          return false;
        }
        await sleep(Math.min(8000, 500 * 2 ** attempt));
      }
    }
    return false;
  }

  settle(chunk) {
    this.inflight = this.inflight.filter((c) => c !== chunk);
    this.emitText();
  }

  // Re-sends chunks that could not be saved. Resolves to the number still failing.
  async retry() {
    const chunks = this.failedChunks.splice(0);
    for (const chunk of chunks) {
      this.inflight.push(chunk);
      this.queue = this.queue.then(() => this.postChunk(chunk));
    }
    await this.queue;
    return this.failedChunks.length;
  }

  failedText() {
    return this.failedChunks.map((c) => c.text).join("");
  }

  // ---- reconnecting --------------------------------------------------------

  handleClose(session, ws) {
    if (session !== this.session || ws !== this.ws) return;
    this.ws = null;
    clearInterval(this.keepaliveTimer);
    this.finishedResolve?.();
    if (this.state === "finishing" || this.state === "done") return;

    // Unexpected: the network dropped, the session expired or the provider
    // refused. Keep what was on screen, close this session, open another.
    this.promoteInterim();
    this.flushText(true);
    this.endSession(session);
    this.state = "reconnecting";
    this.reconnecting = this.reconnect();
  }

  endSession(session) {
    if (!session || session.ended) return;
    session.ended = true;
    const seconds = Math.round((session.sentSamples / this.sampleRate) * 10) / 10;
    // After its chunks are saved, so the server still accepts them.
    const done = this.queue.then(() => finishStreamSession(session.id, seconds).catch(() => {}));
    this.sessionsToFinish.push(done);
  }

  async reconnect() {
    for (let attempt = 0; attempt < RECONNECT_ATTEMPTS; attempt += 1) {
      await sleep(Math.min(8000, 750 * 2 ** attempt));
      if (this.state !== "reconnecting") return false;
      try {
        await this.connect({ continues: true });
        return true;
      } catch (err) {
        if (err?.quiet) break;
      }
    }
    if (this.state !== "reconnecting") return false;
    this.fallBack();
    return false;
  }

  // Gives up on streaming: the audio buffered since the drop goes back to the
  // recorder as a WAV file for the batch transcriber.
  fallBack() {
    this.state = "failed";
    clearInterval(this.flushTimer);
    clearInterval(this.keepaliveTimer);
    this.flushText(true);
    const audio = this.takeBufferedWav();
    this.detach();
    this.onFallback(audio);
  }

  takeBufferedWav() {
    if (this.bufferedSamples < this.sampleRate / 2) return null;
    const blob = encodeWav(this.buffer, this.bufferedSamples, this.sampleRate);
    this.buffer = [];
    this.bufferedSamples = 0;
    return blob;
  }

  // ---- finishing -----------------------------------------------------------

  // Stops streaming, waits for the provider's last final words, saves them
  // and closes the session. Resolves to { audio } where audio is a WAV blob
  // that still needs batch transcription (only when the socket was down).
  async finish() {
    if (this.state === "done") return { audio: null };
    if (this.state === "failed") return { audio: null };
    const wasReconnecting = this.state === "reconnecting";
    this.node?.port.postMessage({ type: "flush" });
    await sleep(120);
    if (wasReconnecting) {
      // Give the reconnect a short chance before falling back.
      await Promise.race([ this.reconnecting, sleep(5000) ]);
    }
    this.state = "finishing";
    clearInterval(this.flushTimer);
    let audio = null;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.drainBuffer();
      const finished = new Promise((resolve) => { this.finishedResolve = resolve; });
      this.send(this.adapter.end());
      const timedOut = await Promise.race([ finished.then(() => false), sleep(FINISH_TIMEOUT_MS).then(() => true) ]);
      if (timedOut) this.promoteInterim();
    } else {
      audio = this.takeBufferedWav();
    }
    this.interim = "";
    this.flushText(true);
    this.endSession(this.session);
    this.detach();
    await this.queue;
    await Promise.all(this.sessionsToFinish);
    this.state = "done";
    this.emitText();
    return { audio };
  }

  detach() {
    clearInterval(this.flushTimer);
    clearInterval(this.keepaliveTimer);
    try {
      this.source?.disconnect(this.node);
    } catch {
      // already disconnected
    }
    if (this.node) this.node.port.onmessage = null;
    this.node = null;
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
  }

  // Page unload or component teardown: no waiting.
  dispose() {
    if (this.state === "done") return;
    this.state = "done";
    this.detach();
    this.endSession(this.session);
  }
}

// PCM16 mono frames -> a WAV blob.
export function encodeWav(frames, samples, sampleRate) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const write = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples * 2, true);
  return new Blob([ header, ...frames.map((f) => f.buffer) ], { type: "audio/wav" });
}
