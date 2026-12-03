// Soniox real-time WebSocket messages -> { finals, interim, finished, error }.
//
// The first message is the JSON config the server minted, which carries the
// short-lived temporary key (never the account key, and never in the URL);
// audio follows as binary PCM16 frames.
//
// Each response carries tokens: final tokens are sent once, non-final ones
// are replaced by the next response. Speakers are strings ("1", "2").
// Markers like "<end>" and "<fin>" are control tokens, not speech.

const MARKER = /^<[a-z_]+>$/i;

export default function sonioxAdapter(session) {
  return {
    name: "soniox",
    opened(ws) {
      ws.send(JSON.stringify(session.config || {}));
    },
    keepalive: () => JSON.stringify({ type: "keepalive" }),
    finalize: () => JSON.stringify({ type: "finalize" }),
    // An empty text frame asks Soniox to finish: it sends the remaining final
    // tokens, then { finished: true }, then closes.
    end: () => "",
    parse(raw) {
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return { finals: [], interim: [] };
      }
      if (data.error_code || data.error_message) {
        return { finals: [], interim: [], error: data.error_message || `Soniox error ${data.error_code}`, code: data.error_code };
      }
      const finals = [];
      const interim = [];
      for (const token of data.tokens || []) {
        const text = token?.text;
        if (typeof text !== "string" || text === "" || MARKER.test(text.trim())) continue;
        const piece = { speaker: token.speaker != null ? String(token.speaker) : null, text };
        (token.is_final ? finals : interim).push(piece);
      }
      return { finals: merge(finals), interim: merge(interim), finished: data.finished === true };
    },
  };
}

// Joins consecutive tokens from the same speaker into one piece.
function merge(pieces) {
  const out = [];
  for (const piece of pieces) {
    const last = out[out.length - 1];
    if (last && last.speaker === piece.speaker) last.text += piece.text;
    else out.push({ ...piece });
  }
  return out;
}
