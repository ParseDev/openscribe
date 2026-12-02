# Chat providers and models, read from RubyLLM's model registry.
#
# The registry ships with the ruby_llm gem. Self-hosters refresh it with
# `bin/rails openscribe:models:refresh`, which also discovers models served by
# a configured local Ollama. Every provider also accepts a custom model ID, so
# a model that is newer than the registry still works.
module LlmCatalog
  # key => RubyLLM provider slug, the RubyLLM config options for the key and
  # base URL, and the preferred defaults (first one present in the registry
  # wins, otherwise the newest listed model).
  PROVIDERS = {
    "openai" => {
      "label" => "OpenAI", "ruby_llm" => :openai,
      "key_option" => :openai_api_key,
      "defaults" => %w[gpt-5-mini gpt-4.1-mini gpt-4o-mini]
    },
    "anthropic" => {
      "label" => "Anthropic", "ruby_llm" => :anthropic,
      "key_option" => :anthropic_api_key,
      "defaults" => %w[claude-sonnet-4-5 claude-sonnet-4-6 claude-haiku-4-5]
    },
    "gemini" => {
      "label" => "Google Gemini", "ruby_llm" => :gemini,
      "key_option" => :gemini_api_key,
      "defaults" => %w[gemini-2.5-flash gemini-flash-latest gemini-2.5-pro]
    },
    "deepseek" => {
      "label" => "DeepSeek", "ruby_llm" => :deepseek,
      "key_option" => :deepseek_api_key,
      "defaults" => %w[deepseek-chat deepseek-v4-flash deepseek-flash]
    },
    "mistral" => {
      "label" => "Mistral", "ruby_llm" => :mistral,
      "key_option" => :mistral_api_key,
      "defaults" => %w[mistral-medium-latest mistral-large-latest mistral-small-latest]
    },
    "openrouter" => {
      "label" => "OpenRouter", "ruby_llm" => :openrouter,
      "key_option" => :openrouter_api_key,
      "defaults" => %w[openai/gpt-5-mini anthropic/claude-sonnet-4.5 openai/gpt-4o-mini]
    },
    "xai" => {
      "label" => "xAI", "ruby_llm" => :xai,
      "key_option" => :xai_api_key,
      "defaults" => %w[grok-4.3 grok-4]
    },
    "perplexity" => {
      "label" => "Perplexity", "ruby_llm" => :perplexity,
      "key_option" => :perplexity_api_key,
      "defaults" => %w[sonar-pro sonar]
    },
    "openai_compatible" => {
      "label" => "OpenAI-compatible endpoint (Groq, Together, vLLM, LM Studio...)",
      "ruby_llm" => :openai, "protocol" => :chat_completions,
      "key_option" => :openai_api_key, "base_option" => :openai_api_base,
      "needs_base_url" => true, "registry" => false,
      # Most compatible servers predate OpenAI's "developer" role.
      "config" => { openai_use_system_role: true },
      "defaults" => %w[llama-3.3-70b-versatile],
      "base_url_placeholder" => "https://api.groq.com/openai/v1"
    },
    "ollama" => {
      "label" => "Ollama (local)", "ruby_llm" => :ollama,
      "key_option" => :ollama_api_key, "base_option" => :ollama_api_base,
      "needs_key" => false, "local" => true,
      "default_base_url" => "http://localhost:11434/v1",
      "base_url_placeholder" => "http://localhost:11434/v1",
      # Ollama models only enter the registry after a refresh against a
      # running server, so suggest common ones until then.
      "defaults" => %w[llama3.1 qwen2.5 gemma3 mistral],
      "suggestions" => %w[llama3.1 qwen2.5 gemma3 mistral]
    }
  }.freeze

  # Registry entries that are chat-capable on paper but useless for drafting
  # a note: speech, realtime, image, search, embedding and OCR models.
  NOT_FOR_NOTES = /transcribe|tts|whisper|audio|realtime|-live|image|banana|moderation|ocr|embed|
                   robotics|lyria|\Aaqa\z|\bstt\b|:batch\z|search|research|fim|computer-use|codex|vibe-cli|translate|
                   \A(low|medium|high|xhigh|fast)\z/x
  # Dated snapshots duplicate an alias (gpt-4o-2024-08-06, claude-...-20250929).
  SNAPSHOT = /\d{4}-\d{2}-\d{2}|-\d{8}\z|-\d{4}\z/

  MODEL_ID = %r{\A[\w.:/@+\-]{1,200}\z}

  def self.provider_keys
    PROVIDERS.keys
  end

  def self.spec(provider)
    PROVIDERS[provider.to_s]
  end

  def self.needs_key?(provider)
    spec(provider)&.fetch("needs_key", true) != false
  end

  def self.local?(provider)
    spec(provider)&.dig("local") == true
  end

  def self.needs_base_url?(provider)
    spec(provider)&.dig("needs_base_url") == true
  end

  def self.accepts_base_url?(provider)
    spec(provider)&.key?("base_option") == true
  end

  # Model IDs suitable for note drafting, newest first.
  def self.models(provider)
    entry = spec(provider)
    return [] unless entry
    return Array(entry["suggestions"]) if entry["registry"] == false

    listed = RubyLLM.models.chat_models.by_provider(entry["ruby_llm"]).all
      .select { |model| note_model?(model) }
      .sort_by { |model| [-(model.created_at&.to_i || 0), model.id] }
      .map(&:id)
      .uniq
    listed.presence || Array(entry["suggestions"])
  rescue StandardError => e
    Rails.logger.warn("OpenScribe model registry unavailable: #{e.class}")
    Array(entry&.dig("suggestions"))
  end

  def self.note_model?(model)
    output = Array(model.modalities&.output).map(&:to_s)
    return false if output.any? && !output.include?("text")

    !model.id.match?(NOT_FOR_NOTES) && !model.id.match?(SNAPSHOT)
  end

  def self.default_model(provider)
    entry = spec(provider)
    return nil unless entry

    listed = models(provider)
    Array(entry["defaults"]).find { |id| listed.include?(id) } ||
      listed.first || Array(entry["defaults"]).first
  end

  # Any provider accepts a custom model ID; this checks its shape only.
  def self.valid_model?(provider, model)
    spec(provider).present? && model.to_s.match?(MODEL_ID)
  end

  def self.as_json(providers = provider_keys)
    providers.index_with do |key|
      entry = spec(key)
      {
        "label" => entry["label"],
        "default" => default_model(key),
        "models" => models(key),
        "needs_key" => needs_key?(key),
        "needs_base_url" => needs_base_url?(key),
        "base_url" => accepts_base_url?(key),
        "base_url_placeholder" => entry["base_url_placeholder"],
        "custom_model" => true
      }.compact
    end
  end
end
