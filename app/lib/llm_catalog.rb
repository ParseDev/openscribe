# The model allowlist. Keep this short and honest: these are the defaults most
# self-hosters have access to. openai_compatible and ollama also accept a custom
# model string (the UI exposes a free-text field for those).
module LlmCatalog
  CATALOG = {
    "openai" => {
      "label" => "OpenAI",
      "default" => "gpt-4o-mini",
      "models" => %w[gpt-4o-mini gpt-4o],
      "transcription" => %w[whisper-1 gpt-4o-transcribe],
      "needs_key" => true
    },
    "anthropic" => {
      "label" => "Anthropic",
      "default" => "claude-sonnet-4-5",
      "models" => %w[claude-sonnet-4-5 claude-haiku-4-5],
      "transcription" => [],
      "needs_key" => true
    },
    "openai_compatible" => {
      "label" => "OpenAI-compatible (Groq, OpenRouter, DeepSeek, vLLM…)",
      "default" => "llama-3.3-70b-versatile",
      "models" => [],
      "transcription" => %w[whisper-1 gpt-4o-transcribe],
      "needs_key" => true,
      "needs_base_url" => true,
      "custom_model" => true
    },
    "ollama" => {
      "label" => "Ollama (local)",
      "default" => "llama3.1",
      "models" => %w[llama3.1 qwen2.5 gemma3 mistral],
      "transcription" => [],
      "needs_key" => false,
      "custom_model" => true
    }
  }.freeze

  def self.as_json
    CATALOG
  end

  def self.default_model(provider)
    (CATALOG[provider.to_s] || {})["default"].presence
  end

  def self.valid_model?(provider, model)
    entry = CATALOG[provider.to_s]
    return false unless entry
    return true if entry["custom_model"]
    entry["models"].include?(model)
  end
end
