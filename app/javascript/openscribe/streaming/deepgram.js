// Deepgram live WebSocket messages -> { finals, interim, finished, error }.
//
// The socket URL (minted by the server) carries the model and audio options;
// the short-lived token travels as the subprotocols ["bearer", <token>].
// Audio is sent as binary PCM16 frames.
//
// "Results" messages with is_final: true are settled text for their stretch
// of audio; is_final: false is an interim guess that the next message
// replaces. Words carry a 0-based speaker number when diarization is on.
// CloseStream makes Deepgram send the last results and Metadata, then close.

export default function deepgramAdapter() {
  return {
    name: "deepgram",
    opened() {},
    keepalive: () => JSON.stringify({ type: "KeepAlive" }),
    finalize: () => JSON.stringify({ type: "Finalize" }),
    end: () => JSON.stringify({ type: "CloseStream" }),
    parse(raw) {
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return { finals: [], interim: [] };
      }
      if (data.type === "Error" || data.err_code || (data.error && !data.type)) {
        return { finals: [], interim: [], error: data.description || data.err_msg || data.message || "Deepgram error" };
      }
      if (data.type === "Metadata") return { finals: [], interim: null, finished: true };
      if (data.type !== "Results") return { finals: [], interim: null };

      const alternative = data.channel?.alternatives?.[0];
      const pieces = piecesFrom(alternative);
      if (data.is_final) return { finals: pieces, interim: [] };
      return { finals: [], interim: pieces };
    },
  };
}

function piecesFrom(alternative) {
  if (!alternative) return [];
  const words = Array.isArray(alternative.words) ? alternative.words : [];
  if (words.length === 0) {
    const text = (alternative.transcript || "").trim();
    return text ? [ { speaker: null, text: ` ${text}` } ] : [];
  }
  const out = [];
  for (const word of words) {
    const text = word.punctuated_word || word.word;
    if (!text) continue;
    const speaker = Number.isInteger(word.speaker) ? String(word.speaker + 1) : null;
    const last = out[out.length - 1];
    if (last && last.speaker === speaker) last.text += ` ${text}`;
    else out.push({ speaker, text: ` ${text}` });
  }
  return out;
}
