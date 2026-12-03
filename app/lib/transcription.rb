# Speech to text. Each provider has an adapter with one method:
#
#   adapter.transcribe(io_or_path, filename:, language: nil) # => Transcription::Result
#
# Result#text is the transcript (with "Speaker 1:" lines when the provider
# diarized more than one speaker) and Result#duration_seconds the audio length
# the provider reported (or ffprobe measured), so a deployment can meter usage
# from the "openscribe.stt_usage" notification:
#
#   ActiveSupport::Notifications.subscribe("openscribe.stt_usage") do |event|
#     event.payload # => { user_id:, provider:, model:, duration_seconds: }
#   end
#
# Anything set in adapter.usage_metadata (for example { visit_id: 12 }) is
# added to the payload.
#
# Live streaming (Soniox real-time models, Deepgram): the browser streams
# audio straight to the provider over a WebSocket, so provider keys never
# leave the server. adapter.streaming_session mints a short-lived credential
# (a Soniox temporary API key, a Deepgram JWT) and returns
# { provider:, model:, ws_url:, protocols:, config:, expires_at:, ... }.
# Minting goes through the same ProviderResolver hooks as batch
# (authorize!(:transcribe), stt_config, permit_stt!); openai_compatible and
# any custom base URL never stream. Every mint is recorded as a
# StreamSession, and the usage event fires once per session when the browser
# reports how long it streamed:
#
#   { user_id:, provider:, model:, duration_seconds:, streaming: true, visit_id: }
#
# duration_seconds = min(seconds the browser reported, wall-clock seconds
# since the session was minted, 4 hours), so a client cannot over- or
# under-report past what the server observed. Sessions never reported are
# closed by the next mint after 10 idle minutes and metered up to the last
# transcript chunk received.
module Transcription
  class Error < ProviderError; end

  Result = Struct.new(:text, :duration_seconds, :provider, :model, keyword_init: true) do
    def to_s = text.to_s
  end

  USAGE_EVENT = "openscribe.stt_usage"
  MODEL_ID = LlmCatalog::MODEL_ID
  LANGUAGE = /\A[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?\z/

  PROVIDERS = {
    "openai" => {
      "label" => "OpenAI", "adapter" => "OpenaiWhisper",
      "models" => %w[whisper-1 gpt-4o-transcribe gpt-4o-mini-transcribe gpt-4o-transcribe-diarize],
      "default" => "whisper-1", "default_base_url" => "https://api.openai.com/v1",
      "diarization" => "gpt-4o-transcribe-diarize only"
    },
    "openai_compatible" => {
      "label" => "OpenAI-compatible endpoint (Groq, whisper.cpp server...)", "adapter" => "OpenaiWhisper",
      "models" => [], "default" => "whisper-1", "needs_base_url" => true, "needs_key" => false,
      "base_url_placeholder" => "https://api.groq.com/openai/v1"
    },
    "deepgram" => {
      "label" => "Deepgram", "adapter" => "Deepgram",
      "models" => %w[nova-3 nova-3-medical nova-2], "default" => "nova-3", "diarization" => "included",
      # Every Deepgram model streams.
      "streaming" => { "default" => "nova-3" }
    },
    "soniox" => {
      "label" => "Soniox", "adapter" => "Soniox",
      "models" => %w[stt-rt-v6 stt-async-v6], "default" => "stt-async-v6", "diarization" => "included",
      # Real-time models stream; async ones (the batch default) upload chunks.
      "streaming" => { "default" => "stt-rt-v6", "pattern" => /\Astt-rt-/, "batch_model" => "stt-async-v6" }
    },
    "assemblyai" => {
      "label" => "AssemblyAI", "adapter" => "AssemblyAi",
      "models" => %w[assemblyai-stt-3-7], "default" => "assemblyai-stt-3-7", "diarization" => "included"
    }
  }.freeze

  def self.provider_keys = PROVIDERS.keys
  def self.spec(provider) = PROVIDERS[provider.to_s]
  def self.openai_format?(provider) = %w[openai openai_compatible].include?(provider.to_s)
  def self.accepts_base_url?(provider) = provider.to_s == "openai_compatible"
  def self.needs_base_url?(provider) = spec(provider)&.dig("needs_base_url") == true
  def self.needs_key?(provider) = spec(provider)&.fetch("needs_key", true) != false
  def self.models(provider) = Array(spec(provider)&.dig("models"))
  def self.default_model(provider) = spec(provider)&.dig("default")

  # Whether +model+ streams live for +provider+ (base URLs are checked by the
  # adapter: a custom endpoint never streams).
  def self.streaming_model?(provider, model)
    streaming = spec(provider)&.dig("streaming") or return false
    pattern = streaming["pattern"]
    pattern ? model.to_s.match?(pattern) : true
  end

  def self.streaming_default(provider) = spec(provider)&.dig("streaming", "default")

  def self.valid_model?(provider, model)
    spec(provider).present? && model.to_s.match?(MODEL_ID)
  end

  def self.from_settings(user, resolver: ProviderResolver.current)
    config = resolver.stt_config(user)
    resolver.permit_stt!(user, provider: config.provider, model: config.model)
    build(provider: config.provider, model: config.model, api_key: config.api_key,
          base_url: config.base_url, trusted_base_url: config.trusted_base_url, user_id: user&.id)
  rescue ProviderError => e
    raise e.is_a?(Error) ? e : Error.new(e.message)
  end

  def self.build(provider:, model: nil, api_key: nil, base_url: nil, trusted_base_url: false, user_id: nil, **options)
    entry = spec(provider) or raise Error, "Unknown speech-to-text provider."
    const_get(entry["adapter"]).new(
      provider: provider.to_s, model: model.presence || entry["default"], api_key: api_key,
      base_url: base_url, trusted_base_url: trusted_base_url, user_id: user_id, **options
    )
  end

  def self.as_json(providers = provider_keys)
    providers.index_with do |key|
      entry = spec(key)
      {
        "label" => entry["label"],
        "default" => entry["default"],
        "models" => entry["models"],
        "needs_key" => needs_key?(key),
        "needs_base_url" => needs_base_url?(key),
        "base_url_placeholder" => entry["base_url_placeholder"],
        "diarization" => entry["diarization"],
        "streaming" => entry.key?("streaming"),
        "streaming_default" => streaming_default(key),
        "streaming_models" => (entry["models"].select { |model| streaming_model?(key, model) } if entry["streaming"]),
        "custom_model" => true
      }.compact
    end
  end
end
