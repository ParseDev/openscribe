#!/usr/bin/env node
// Local stand-in for the Soniox and Deepgram real-time APIs, for development
// walkthroughs and screenshots. It never talks to the real providers.
//
//   node scripts/mock-stt-ws.mjs            # listens on 127.0.0.1:3297
//   OPENSCRIBE_STT_WS_OVERRIDE=http://127.0.0.1:3297 bin/rails server
//
// The Rails override (development and test only) sends token minting and the
// browser's WebSocket here:
//   POST /soniox/v1/auth/temporary-api-key     -> { api_key, expires_at }
//   POST /deepgram/v1/auth/grant               -> { access_token, expires_in }
//   WS   /soniox/transcribe-websocket          Soniox message format
//   WS   /deepgram/v1/listen                   Deepgram message format
//
// While audio arrives, a fictional two-speaker visit is "recognised" one word
// at a time: the newest words stay interim for a moment before turning final,
// so the UI shows both. Options (environment):
//   MOCK_STT_PORT=3297
//   MOCK_STT_WORD_MS=380        time per word
//   MOCK_STT_DROP_AFTER_MS=0    close the first socket after this long (tests reconnecting)
//   MOCK_STT_MINT_FAIL=0        1: refuse to mint tokens (tests the batch fallback)
import http from "node:http";
import { randomBytes } from "node:crypto";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.MOCK_STT_PORT || 3297);
const WORD_MS = Number(process.env.MOCK_STT_WORD_MS || 380);
const DROP_AFTER_MS = Number(process.env.MOCK_STT_DROP_AFTER_MS || 0);
const MINT_FAIL = process.env.MOCK_STT_MINT_FAIL === "1";
const INTERIM_WORDS = 4;

// Fictional visit. Speaker 1 is the clinician, speaker 2 the patient.
const SCRIPT = [
  [ 1, "Good morning. What brings you in today?" ],
  [ 2, "I've had a sore throat and a mild fever for about three days." ],
  [ 1, "Any cough, trouble swallowing, or ear pain?" ],
  [ 2, "A dry cough at night, swallowing hurts a little, no ear pain." ],
  [ 1, "Have you taken anything for it so far?" ],
  [ 2, "Just ibuprofen twice a day, and it helps with the fever." ],
  [ 1, "Let me take a look. Your throat is red but there's no exudate, and the lymph nodes are slightly tender." ],
  [ 1, "This looks like a viral pharyngitis. Rest, fluids, and keep the ibuprofen as needed." ],
  [ 2, "Okay. Should I come back if it gets worse?" ],
  [ 1, "Yes, come back if the fever lasts more than five days or swallowing gets hard." ],
];
const WORDS = SCRIPT.flatMap(([ speaker, line ]) => line.split(" ").map((word) => ({ speaker, word })));

const tokens = new Set();
let connections = 0;
// A reconnect carries on with the script, as a real provider would with new audio.
let resumeAt = 0;

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    if (req.method === "POST" && MINT_FAIL) return json(res, 503, { error: "mock mint disabled" });
    if (req.method === "POST" && req.url === "/soniox/v1/auth/temporary-api-key") {
      const key = `temp:${randomBytes(12).toString("hex")}`;
      tokens.add(key);
      return json(res, 200, { api_key: key, expires_at: new Date(Date.now() + 60000).toISOString() });
    }
    if (req.method === "POST" && req.url === "/deepgram/v1/auth/grant") {
      const token = `mockjwt.${randomBytes(12).toString("hex")}.sig`;
      tokens.add(token);
      return json(res, 200, { access_token: token, expires_in: 60 });
    }
    return json(res, 404, { error: "not found" });
  });
});

// Browsers fail the handshake unless one offered subprotocol is echoed.
const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => [ ...protocols ][0] || false });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  const offered = (req.headers["sec-websocket-protocol"] || "").split(",").map((p) => p.trim());
  const provider = url.pathname === "/soniox/transcribe-websocket" ? "soniox"
    : url.pathname === "/deepgram/v1/listen" ? "deepgram" : null;
  // Deepgram sends the token as a subprotocol; Soniox in its first message.
  const credential = provider === "deepgram" ? offered[1] : "config";
  if (!provider || !credential || (provider === "deepgram" && !tokens.has(credential))) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  if (provider === "deepgram") tokens.delete(credential); // single use, like the real tokens
  wss.handleUpgrade(req, socket, head, (ws) => run(ws, provider, url));
});

function run(ws, provider, url) {
  connections += 1;
  const id = connections;
  let configured = provider === "deepgram";
  let lastAudioAt = 0;
  let audioBytes = 0;
  let next = resumeAt; // index of the next word to recognise
  let finalized = resumeAt; // words already sent as final
  let closed = false;
  log(`#${id} ${provider} open${provider === "deepgram" ? ` ${url.search}` : ""}`);

  const send = (obj) => { if (!closed) ws.send(JSON.stringify(obj)); };

  const emit = (finalUpTo) => {
    const finals = WORDS.slice(finalized, finalUpTo);
    const interim = WORDS.slice(finalUpTo, next);
    finalized = finalUpTo;
    if (provider === "soniox") {
      const tokenList = [
        ...finals.map((w, i) => sonioxToken(w, finalized - finals.length + i, true)),
        ...interim.map((w, i) => sonioxToken(w, finalUpTo + i, false)),
      ];
      send({ tokens: tokenList, final_audio_proc_ms: finalized * WORD_MS, total_audio_proc_ms: next * WORD_MS });
    } else {
      if (finals.length) send(deepgramResult(finals, true));
      send(deepgramResult(interim, false));
    }
  };

  const timer = setInterval(() => {
    if (!configured || Date.now() - lastAudioAt > 2500) return;
    if (next >= WORDS.length) next = finalized = 0; // loop the script
    next += 1;
    emit(Math.max(finalized, next - INTERIM_WORDS));
  }, WORD_MS);

  let finished = false;
  const finishAll = () => {
    finished = true;
    emit(next);
    if (provider === "soniox") {
      send({ tokens: [], final_audio_proc_ms: next * WORD_MS, total_audio_proc_ms: next * WORD_MS, finished: true });
    } else {
      send({ type: "Metadata", request_id: `mock-${id}`, duration: audioBytes / 32000, channels: 1 });
    }
    setTimeout(() => ws.close(1000), 50);
  };

  if (DROP_AFTER_MS > 0 && id === 1) {
    setTimeout(() => {
      log(`#${id} dropping the connection (MOCK_STT_DROP_AFTER_MS)`);
      ws.close(1011, "mock drop");
    }, DROP_AFTER_MS);
  }

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      if (!configured) return send({ error_code: 400, error_message: "Send the config first." });
      lastAudioAt = Date.now();
      audioBytes += data.length;
      return undefined;
    }
    const text = data.toString();
    if (provider === "soniox") {
      if (text === "") return finishAll();
      const msg = safeParse(text);
      if (!configured) {
        if (!tokens.delete(msg?.api_key)) {
          send({ error_code: 401, error_message: "Invalid or expired temporary API key." });
          return ws.close(1000);
        }
        if (!msg?.model || msg.audio_format !== "pcm_s16le" || msg.sample_rate !== 16000) {
          send({ error_code: 400, error_message: "Invalid config." });
          return ws.close(1000);
        }
        configured = true;
        log(`#${id} soniox config model=${msg.model} diarization=${msg.enable_speaker_diarization}`);
        return undefined;
      }
      if (msg?.type === "finalize") return emit(next);
      return undefined; // keepalive
    }
    const msg = safeParse(text);
    if (msg?.type === "CloseStream") return finishAll();
    if (msg?.type === "Finalize") return emit(next);
    return undefined; // KeepAlive
  });

  ws.on("close", () => {
    closed = true;
    clearInterval(timer);
    // A clean stop ends the visit; the next one starts the script over.
    resumeAt = finished || next >= WORDS.length ? 0 : next;
    log(`#${id} ${provider} closed after ${(audioBytes / 32000).toFixed(1)} s of audio`);
  });
}

function sonioxToken({ speaker, word }, index, isFinal) {
  return {
    text: index === 0 || WORDS[index - 1]?.speaker !== speaker ? word : ` ${word}`,
    start_ms: index * WORD_MS,
    end_ms: (index + 1) * WORD_MS,
    confidence: 0.97,
    is_final: isFinal,
    speaker: String(speaker),
  };
}

function deepgramResult(words, isFinal) {
  return {
    type: "Results",
    is_final: isFinal,
    speech_final: isFinal,
    channel: {
      alternatives: [ {
        transcript: words.map((w) => w.word).join(" "),
        confidence: 0.98,
        words: words.map((w) => ({
          word: w.word.toLowerCase().replace(/[^a-z0-9']/g, ""),
          punctuated_word: w.word,
          speaker: w.speaker - 1,
          confidence: 0.98,
        })),
      } ],
    },
  };
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function log(message) {
  process.stdout.write(`[mock-stt] ${message}\n`);
}

server.listen(PORT, "127.0.0.1", () => log(`listening on http://127.0.0.1:${PORT}`));
