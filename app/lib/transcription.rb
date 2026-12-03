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
      "models" => %w[nova-3 nova-3-medical nova-2], "default" => "nova-3", "diarization" => "included"
    },
    "soniox" => {
      "label" => "Soniox", "adapter" => "Soniox",
      "models" => %w[stt-async-v6], "default" => "stt-async-v6", "diarization" => "included"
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
        "custom_model" => true
      }.compact
    end
  end
end
