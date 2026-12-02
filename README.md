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
- MediaRecorder sends multipart audio to `POST /api/transcribe`. The Ruby gateway
  at `app/lib/llm_gateway.rb` calls the selected provider directly.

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

| Provider | Settings | Browser audio transcription |
| --- | --- | --- |
| OpenAI | API key and a model from the catalog | Yes |
| Anthropic | API key and a model from the catalog | Paste a transcript |
| OpenAI-compatible | Base URL, key, and an endpoint-specific model ID | If the endpoint offers `/audio/transcriptions` |
| Ollama | Running Ollama at `http://localhost:11434` and an installed model | Paste a transcript |

For a compatible service, use its API root, such as
`https://api.groq.com/openai/v1`, and replace the suggested model if needed.
Audio uses OpenAI-style multipart transcription. Review generated text before
using it as a clinical record.

## Privacy

The development database is `storage/openscribe_development.sqlite3`. Settings
values, including provider API keys, are encrypted at rest with Active Record
encryption. Visits and notes are stored unencrypted, so protect the database
file. Generation sends the transcript and prompt to the configured provider.
Recording sends audio to the configured transcription endpoint. Ollama keeps
generation local when you paste a transcript.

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
- `HOSTED=true` for a public, multi-user instance. It rejects provider base URLs
  that resolve to private, loopback, link-local, or CGNAT addresses, disables
  Ollama, and shows a hosted preview notice in the workspace.

Sign-up is limited to 5 per hour per IP, log-in to 10 attempts per 3 minutes
per IP, and generation and transcription to 30 per hour per account.
Password reset by email is not included yet.

## Verification

Run `bin/rails test` for models, API behavior, and stubbed provider requests.
With `bin/dev` serving a disposable seeded database, run `node scripts/shot.mjs`
for a Chromium walkthrough against a local mock provider. Set `CHROME_PATH` if
Chromium is installed in a custom location.

## License

[MIT](LICENSE)
