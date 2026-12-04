# OpenScribe

OpenScribe is an MIT-licensed, self-hosted AI medical scribe. Record a visit or
paste a transcript, then draft a SOAP, full, or procedure note with a model you
choose. Review and edit the draft one section at a time.

## Architecture

- Rails 8.1 serves the landing page and the JSON API. React 19, Vite, and Tailwind
  4 power the workspace at `/app`.
- Email and password accounts use the Rails 8 authentication generator
  (`has_secure_password`, database sessions, a signed cookie). Every visit and
  setting belongs to one account, and the API only reads the signed-in user's
  rows. Sign up at `/signup` and log in at `/login`.
- SQLite stores users, visits, and settings. Each note has the shape
  `{"template":"soap","sections":[{"key":"plan","title":"Plan","markdown":"..."}]}`.
  The order of sections in the array is the order shown in the workspace.
- `POST /api/visits/:id/generate` streams `section_start`, `delta`, `done`, and
  `error` events. `PATCH /api/visits/:id` saves edits.
- Note generation goes through [RubyLLM](https://rubyllm.com) in
  `app/lib/llm_gateway.rb`. Each request builds its own `RubyLLM.context` with
  the signed-in account's key, so accounts never share credentials.
- MediaRecorder sends multipart audio to `POST /api/transcribe`. The adapters in
  `app/lib/transcription/` call the selected speech-to-text provider directly.

## Local setup

Install Ruby 3.4.8, Node.js 22.12 or later, and SQLite.

```bash
git clone https://github.com/ParseDev/openscribe.git
cd openscribe
bin/setup --skip-server
bin/dev
```

Open `http://localhost:3100/signup` and create an account. Each new account
starts with two fictional sample visits. Setup also creates
`demo@openscribe.local` on a fresh database and prints its random password once.
Use the settings gear to choose a provider and model. Open a visit and select **Generate note**. Rails listens on
port 3100 and Vite uses 3101. Running `bin/setup` without `--skip-server` starts
both automatically.

## Bring your own model

Pick a provider and model in Settings. The model list comes from RubyLLM's model
registry, and every provider also takes a custom model ID, so a model released
after your registry was built still works.

| Provider | Settings |
| --- | --- |
| OpenAI | API key and a model |
| Anthropic | API key and a model |
| Google Gemini | API key and a model |
| DeepSeek | API key and a model |
| Mistral | API key and a model |
| OpenRouter | API key and any OpenRouter model ID |
| xAI | API key and a model |
| Perplexity | API key and a model |
| OpenAI-compatible | Base URL, optional key, and an endpoint-specific model ID |
| Ollama | Running Ollama (default `http://localhost:11434/v1`) and an installed model |

For a compatible service, use its API root, such as
`https://api.groq.com/openai/v1`. Compatible endpoints use the Chat Completions
API with the `system` role, which Groq, Together, vLLM, LM Studio and llama.cpp
all accept. Review generated text before using it as a clinical record.

### Refresh the model list

The registry ships with the `ruby_llm` gem. To pick up newer models, run:

```bash
bin/rails openscribe:models:refresh
```

It downloads RubyLLM's published catalog and saves it to
`storage/ruby_llm_models.json` (set `OPENSCRIBE_MODEL_REGISTRY` to use another
path). Provider keys passed for that run, such as `OPENAI_API_KEY=...`, add the
models your account can see. With `OLLAMA_API_BASE=http://localhost:11434/v1`
it also lists the models installed in your Ollama. In Docker, run it with
`docker compose exec web bin/rails openscribe:models:refresh`; the file lives
on the `storage` volume, so it survives rebuilds.

## Speech to text

Recording uses its own provider, model and key, set in the Speech to text part
of Settings.

| Provider | Default model | Speaker labels | Notes |
| --- | --- | --- | --- |
| OpenAI | `whisper-1` | With `gpt-4o-transcribe-diarize` | Leave the key blank to reuse your OpenAI note model key |
| OpenAI-compatible | `whisper-1` | No | Any `/audio/transcriptions` server, such as Groq or a local whisper.cpp server. Key optional |
| Deepgram | `nova-3` | Yes | Live streaming (see below); pre-recorded API with `smart_format` and `diarize` for uploads |
| Soniox | `stt-async-v6` | Yes | `stt-rt-v6` streams live (see below). Async API: the uploaded file and transcript are deleted once the text is back |
| AssemblyAI | `assemblyai-stt-3-7` | Yes | The transcript is deleted once the text is back |

When a provider separates speakers, the transcript gets `Speaker 1:` and
`Speaker 2:` lines. Each adapter returns the text and the audio length in
seconds.

### Live streaming (Soniox and Deepgram)

Soniox real-time models (`stt-rt-v6`) and every Deepgram model stream: words
appear in the transcript while you talk, and the note starts seconds after you
stop. Settings marks these as "Live streaming" and picks the streaming model
when you switch to Soniox or Deepgram. Soniox `stt-async-v6` and the other
providers upload audio in chunks, as before.

- The browser asks `POST /api/transcriptions/stream_session` for a session.
  The server mints a short-lived credential with the account's key (a Soniox
  temporary API key, a Deepgram access token) and the browser opens the
  provider's WebSocket itself. The account key never reaches the browser, and
  the CSP `connect-src` allows only `wss://stt-rt.soniox.com` and
  `wss://api.deepgram.com`.
- Final words are saved as `Speaker N:` lines. Words the provider may still
  revise are shown greyed and are never saved.
- If the socket drops, the browser mints a new session and reconnects. If
  streaming cannot start, recording falls back to chunked uploads to the batch
  endpoint.
- `POST /api/transcriptions/stream_session/:id/finish` reports the seconds
  streamed. The server meters the smaller of that and the session's wall time,
  and publishes `openscribe.stt_usage` like a batch chunk.

## Note templates

Every template picker (the note header, the visit's details rail, and the
default template in Settings) lists the built-in templates and the account's
own, and ends with **+ Create new template**:

- **Create with AI**: describe the note you want, and optionally paste an
  example note. The note model drafts a name, instructions for the whole visit,
  and sections into the editor. Nothing is saved until you select **Save
  template**.
- **Build manually**: a name, instructions for the whole visit, and ordered
  sections. Each section has a title and a prompt that says what it should
  contain. Templates have 1 to 30 sections.

A new template is selected right away. On a visit that already has a note,
OpenScribe offers to regenerate it with the new template. From Settings, the
new template becomes the account default. Custom rows have Edit and Delete,
and deleting the default template resets the default to SOAP. Built-in rows
have Duplicate, which opens a copy in the editor as a new template.

## Server-managed providers

A clinic that runs one OpenScribe for its staff can set the providers, models
and keys for every account in the environment (`.env` with Docker):

| Variable | Pins |
| --- | --- |
| `OPENSCRIBE_LLM_PROVIDER` | Note model provider, such as `anthropic` or `ollama` |
| `OPENSCRIBE_LLM_MODEL` | Note model ID |
| `OPENSCRIBE_LLM_API_KEY` | Note model API key |
| `OPENSCRIBE_LLM_BASE_URL` | Base URL for `openai_compatible` or `ollama` |
| `OPENSCRIBE_STT_PROVIDER` | Speech-to-text provider, such as `deepgram` |
| `OPENSCRIBE_STT_MODEL` | Speech-to-text model ID |
| `OPENSCRIBE_STT_API_KEY` | Speech-to-text API key |
| `OPENSCRIBE_STT_BASE_URL` | Base URL for an `openai_compatible` speech-to-text server |

Set any subset. A pinned value overrides what an account saved, Settings shows
it as "Set by your administrator", and the API refuses to change it. Keys set
this way are never sent to the browser. If you pin a provider but not a key,
each account still adds its own key. When you pin a provider, pin its model
too, so accounts don't keep a model saved for a different provider. Base URLs set here are trusted, so they
may point at a private network (for example an Ollama container) even when
`HOSTED=true`.

### Hooks for other deployments

- After every note, OpenScribe publishes `openscribe.llm_usage` with
  `user_id`, `provider`, `model`, `input_tokens`, `output_tokens` and
  `operation`. After every recording chunk it publishes `openscribe.stt_usage`
  with `user_id`, `provider`, `model` and `duration_seconds`. Subscribe with
  `ActiveSupport::Notifications.subscribe` to meter usage. Both events also
  carry `visit_id` when the request belongs to a visit.
- `ProviderResolver` decides the effective provider, model, endpoint and key for
  each account, and which providers and models it may choose. Subclass it and set
  `Rails.application.config.x.openscribe.provider_resolver = "MyResolver"` in an
  initializer to limit models per user without changing core code.
- `ProviderResolver#authorize!(user, operation)` runs before every request that
  reaches a provider (`:generate`, `:transcribe`, `:test`). Raise
  `ProviderResolver::Denied.new(message, status:, details:)` to refuse it; the
  API answers with that status and `{ "error": message }` merged with
  `details`. A `details[:link]` of `{ label:, href: }` (a same-origin path) is
  shown as a link next to the error in the workspace.
- `ProviderResolver#default_llm_model(user, provider)` picks the model used
  when an account has not chosen one, and Settings shows it as the default.
- `ProviderResolver#managed_fields(user)` lists the Settings fields a user
  cannot change. Settings shows them as set by the administrator, and the API
  ignores them on update.
- `Rails.application.config.x.openscribe.account_links = [{ label:, href: }]`
  adds same-origin links to the workspace account menu.
- An engine or plugin can add sign-in options under the log-in and sign-up
  forms by providing the partial `auth/_extra_providers`.

## Privacy

The development database is `storage/openscribe_development.sqlite3`. Settings
values, including provider API keys, are encrypted at rest with Active Record
encryption. Visits and notes are stored unencrypted, so protect the database
file. Generation sends the transcript and prompt to the configured provider.
Recording sends audio to the configured speech-to-text provider. Ollama keeps
generation local when you paste a transcript, and a local whisper.cpp server
keeps recording local too. Request and response bodies are never written to
the log.

## Deploy

`docker compose up -d --build` runs the app behind Caddy with automatic TLS.
Copy `deploy/.env.example` to `.env` and set:

- `APP_HOST`: the public hostname.
- `SECRET_KEY_BASE`: output of `bin/rails secret`.
- `ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY`,
  `ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY`, and
  `ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT`: run
  `bin/rails db:encryption:init` and copy the three values. Production refuses
  to boot without them. Development and test use fixed fake keys.
- `HOSTED=true` for a public, multi-user instance. It rejects chat and
  speech-to-text base URLs that resolve to private, loopback, link-local, or
  CGNAT addresses, pins each request to the address it checked, disables
  Ollama, and shows a hosted preview notice in the workspace.
- Optionally, the `OPENSCRIBE_*` variables from
  [Server-managed providers](#server-managed-providers).

Sign-up is limited to 5 per hour per IP, log-in to 10 attempts per 3 minutes
per IP, and generation and transcription to 30 per hour per account.
Password reset by email is not included yet.

## Verification

Run `bin/rails test` for models, API behavior, and stubbed provider requests.
With `bin/dev` serving a disposable seeded database, run `node scripts/shot.mjs`
for a Chromium walkthrough against a local mock provider. Set `CHROME_PATH` if
Chromium is installed in a custom location.

To walk through live streaming and custom templates without provider accounts:

```bash
node scripts/mock-stt-ws.mjs &   # Soniox- and Deepgram-shaped mock on :3297
OPENSCRIBE_STT_WS_OVERRIDE=http://127.0.0.1:3297 bin/rails server -p 3140
BASE_URL=http://127.0.0.1:3140 MOCK_LLM_URL=http://127.0.0.1:3299/v1 \
  node scripts/shot-templates.mjs
```

`MOCK_LLM_URL` must point at an OpenAI-compatible chat endpoint that you run
yourself. It must answer the template-draft prompt with template JSON. The
override is read only in development and test.

## License

[MIT](LICENSE)
