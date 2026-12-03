function csrfToken() {
  return document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") || "";
}

function metaContent(name) {
  return document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") || "";
}

export function currentUserEmail() {
  return metaContent("openscribe-user-email");
}

export function isHosted() {
  return metaContent("openscribe-hosted") === "true";
}

// Extra account menu links a deployment adds through
// config.x.openscribe.account_links, for example [{label, href}].
export function accountLinks() {
  try {
    const links = JSON.parse(metaContent("openscribe-account-links") || "[]");
    return Array.isArray(links)
      ? links.filter((link) => link?.label && typeof link.href === "string" && link.href.startsWith("/"))
      : [];
  } catch {
    return [];
  }
}

// A same-origin link the API attached to an error, as { label, href }.
export function errorLink(data) {
  const link = data?.link;
  if (!link?.label || typeof link.href !== "string" || !link.href.startsWith("/")) return null;
  return { label: String(link.label), href: link.href };
}

// The session ended or never existed: send the browser to the login page.
function redirectToLogin() {
  window.location.assign("/login");
}

function handleUnauthorized(res) {
  if (res.status !== 401) return;
  redirectToLogin();
  const err = new Error("Sign in required");
  err.status = 401;
  throw err;
}

export async function logout() {
  try {
    await fetch("/logout", {
      method: "DELETE",
      credentials: "same-origin",
      headers: { Accept: "application/json", "X-CSRF-Token": csrfToken() },
    });
  } finally {
    window.location.assign("/");
  }
}

async function request(path, options = {}) {
  const headers = {
    Accept: "application/json",
    ...(options.headers || {}),
  };

  if (options.method && options.method !== "GET") {
    headers["X-CSRF-Token"] = csrfToken();
  }

  if (options.body && !(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers,
  });

  handleUnauthorized(res);
  if (res.status === 204) return null;

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Unexpected response (${res.status}).`);
    }
  }

  if (!res.ok) {
    const msg =
      data?.error ||
      (Array.isArray(data?.errors) ? data.errors.join(", ") : null) ||
      `Request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

export function fetchVisits(query = "", signal) {
  const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  return request(`/api/visits${qs}`, { signal });
}

export function fetchVisit(id) {
  return request(`/api/visits/${id}`);
}

export function createVisit(visit) {
  return request("/api/visits", {
    method: "POST",
    body: JSON.stringify({ visit }),
  });
}

export function updateVisit(id, visit) {
  return request(`/api/visits/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ visit }),
  });
}

export function deleteVisit(id) {
  return request(`/api/visits/${id}`, { method: "DELETE" });
}

export function fetchPatients(query = "", signal) {
  const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  return request(`/api/patients${qs}`, { signal });
}

export function createPatient(patient) {
  return request("/api/patients", {
    method: "POST",
    body: JSON.stringify({ patient }),
  });
}

export function fetchSettings() {
  return request("/api/settings");
}

export function updateSettings(settings) {
  return request("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ settings }),
  });
}

export function testSettings() {
  return request("/api/settings/test", { method: "POST" });
}

export function fetchCatalog() {
  return request("/api/catalog");
}

export function transcribeAudio(blob, { visitId, filename = "recording.webm" } = {}) {
  const form = new FormData();
  form.append("audio", blob, filename);
  if (visitId) form.append("visit_id", String(visitId));
  return request("/api/transcribe", {
    method: "POST",
    body: form,
  });
}

// Live streaming: the server mints a short-lived provider token for this
// visit; the browser opens the provider WebSocket with it. 422 with
// streaming: false means the account's speech-to-text setup is batch only.
export function createStreamSession(visitId, language) {
  const body = { visit_id: visitId };
  if (language) body.language = language;
  return request("/api/transcriptions/stream_session", { method: "POST", body: JSON.stringify(body) });
}

export function finishStreamSession(sessionId, seconds) {
  return request(`/api/transcriptions/stream_session/${sessionId}/finish`, {
    method: "POST",
    body: JSON.stringify({ seconds }),
    keepalive: true,
  });
}

export function postTranscriptChunk(visitId, { sessionId, seq, text, continues = false }) {
  return request(`/api/visits/${visitId}/transcript_chunks`, {
    method: "POST",
    body: JSON.stringify({ session_id: sessionId, seq, text, continues }),
  });
}

// Note templates: built-ins are read-only; custom ones are "custom:<id>".
export function fetchNoteTemplates() {
  return request("/api/note_templates");
}

export function createNoteTemplate(template) {
  return request("/api/note_templates", { method: "POST", body: JSON.stringify(template) });
}

export function updateNoteTemplate(key, template) {
  return request(`/api/note_templates/${encodeURIComponent(key)}`, {
    method: "PATCH",
    body: JSON.stringify(template),
  });
}

export function deleteNoteTemplate(key) {
  return request(`/api/note_templates/${encodeURIComponent(key)}`, { method: "DELETE" });
}

export function draftNoteTemplate({ description, example }) {
  return request("/api/note_templates/draft", {
    method: "POST",
    body: JSON.stringify({ description, example }),
  });
}

/**
 * Streams POST /api/visits/:id/generate via fetch + ReadableStream.
 * Emits section_start, delta, done, and error events as they arrive.
 */
export async function streamGenerate(
  visitId,
  { template, sectionKey, signal, onSectionStart, onDelta } = {}
) {
  const payload = {};
  if (template) payload.template = template;
  if (sectionKey) payload.section_key = sectionKey;

  const res = await fetch(`/api/visits/${visitId}/generate`, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      "X-CSRF-Token": csrfToken(),
    },
    body: JSON.stringify(payload),
    signal,
  });

  handleUnauthorized(res);

  if (!res.ok) {
    let message = `Generation failed (${res.status})`;
    let data = null;
    try {
      data = await res.json();
      message =
        data?.error ||
        (Array.isArray(data?.errors) ? data.errors.join(", ") : message);
    } catch {
      // ignore parse failure
    }
    const err = new Error(message);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  if (!res.body || !res.headers.get("content-type")?.startsWith("text/event-stream")) {
    throw new Error("No event stream was returned.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let completed = false;

  const dispatchFrame = (rawFrame) => {
    const lines = rawFrame.split(/\r?\n/);
    let eventName = "message";
    const dataLines = [];

    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const parsed = JSON.parse(dataLines.join("\n"));

    if (eventName === "section_start") {
      onSectionStart?.(parsed);
    } else if (eventName === "delta") {
      onDelta?.(parsed);
    } else if (eventName === "done") {
      completed = true;
    } else if (eventName === "error") {
      throw new Error(parsed?.message || "Generation failed.");
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex;
    while ((sepIndex = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const match = buffer.match(/\r?\n\r?\n/);
      const frame = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + match[0].length);
      if (frame.trim()) dispatchFrame(frame);
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    dispatchFrame(buffer);
  }
  if (!completed) throw new Error("The stream ended before the note was saved. Try again.");
}
