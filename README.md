# OpenScribe

OpenScribe is an MIT-licensed, self-hosted AI medical scribe. Record a visit or
paste a transcript, then draft a SOAP, full, or procedure note with a model you
choose. Review and edit the draft one section at a time.

## Architecture

- Rails 8.1 serves the landing page and the JSON API. React 19, Vite, and Tailwind
  4 power the workspace at `/app`.
- SQLite stores visits and settings. Each note has the shape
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

Open the workspace at `http://localhost:3100/app`. Setup adds three fictional
visits to a fresh development database. Use the settings gear to choose a
provider and model. Open a visit and select **Generate note**. Rails listens on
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

The development database is `storage/openscribe_development.sqlite3`. It stores
visits, notes, and the provider key in plaintext. Generation sends the
transcript and prompt to the configured provider. Recording sends audio to the
configured transcription endpoint. Ollama keeps generation local when you paste
a transcript. The workspace is designed for a single user on a trusted machine.

## Verification

Run `bin/rails test` for models, API behavior, and stubbed provider requests.
With `bin/dev` serving a disposable seeded database, run `node scripts/shot.mjs`
for a Chromium walkthrough against a local mock provider. Set `CHROME_PATH` if
Chromium is installed in a custom location.

## License

[MIT](LICENSE)
