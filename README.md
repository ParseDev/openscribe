# OpenScribe

An open-source (MIT) AI medical scribe you can run in ten minutes, with any LLM you
like. It listens to a visit (audio upload or pasted text), streams a structured
clinical note token-by-token, and stores everything locally.

> **Not a medical device.** OpenScribe is a developer tool and a starting point for
> teams building scribe products. Always review generated notes; never deploy it
> against patient data without your own compliance work.

## Why

Commercial scribes lock your notes, your data and your model choice behind a vendor.
OpenScribe is the whole stack in one repo: Rails 8 + React 19, a SQLite file, and a
small hand-written LLM gateway (no heavyweight SDKs). Bring your own API key — or run
fully local with Ollama.

## Architecture

```
Browser (React SPA at /app)
  ├─ visits sidebar ── GET /api/visits
  ├─ note view ─────── GET/PATCH /api/visits/:id      (note = JSON, sections = Markdown)
  ├─ generate ──────── POST /api/visits/:id/generate  (SSE: section_start / delta / done)
  ├─ record ────────── POST /api/transcriptions       (whisper-style multipart)
  └─ settings ──────── GET/PUT /api/settings          (provider, model, key — local SQLite)
Rails 8
  └─ app/lib/llm_gateway.rb  → OpenAI / Anthropic / any OpenAI-compatible base URL / Ollama
```

- **Note contract:** `{"template":"soap","sections":[{"key","title","markdown"}]}` —
  plain JSON, each section Markdown. Diffable, exportable, yours.
- **Streaming:** `ActionController::Live` SSE; the gateway parses provider stream
  formats (OpenAI SSE, Anthropic SSE, Ollama NDJSON) and re-emits section-scoped deltas.
- **Privacy:** your API key and every note stay in `storage/*.sqlite3`. Requests go
  only to the provider you configured.

## Quick start

```bash
git clone https://github.com/eltoob/openscribe.git
cd openscribe
bin/setup        # bundle install, npm install, db:prepare (seeds fictional demo visits)
bin.dev          # Rails on :3100, Vite on :3101
```

Open http://localhost:3100 — landing page — then http://localhost:3100/app.
Click the gear, choose a provider, paste your key (or point at a local Ollama),
open a demo visit and press **Generate note**.

## Providers

| Provider | What you need |
|---|---|
| OpenAI | API key |
| Anthropic | API key |
| OpenAI-compatible | base URL + key (Groq, OpenRouter, DeepSeek, vLLM, …) |
| Ollama | nothing but a running Ollama (default `http://localhost:11434`) |

Transcription uses OpenAI-compatible `/audio/transcriptions` (whisper-style).

## Tests

```bash
bin/rails test   # models, gateway (WebMock), SSE streaming, API
```

## License

MIT — see [LICENSE](LICENSE).
