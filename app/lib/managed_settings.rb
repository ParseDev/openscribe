# Server-managed providers. An administrator can pin providers, models,
# endpoints and keys for every account through the environment:
#
#   OPENSCRIBE_LLM_PROVIDER  OPENSCRIBE_LLM_MODEL  OPENSCRIBE_LLM_API_KEY  OPENSCRIBE_LLM_BASE_URL
#   OPENSCRIBE_STT_PROVIDER  OPENSCRIBE_STT_MODEL  OPENSCRIBE_STT_API_KEY  OPENSCRIBE_STT_BASE_URL
#
# A managed value overrides whatever an account stored, the Settings UI shows
# it as set by the administrator, the API refuses to change it, and keys are
# never returned to the browser. Values are read at call time.
module ManagedSettings
  ENV_VARS = {
    "llm.provider" => "OPENSCRIBE_LLM_PROVIDER",
    "llm.model" => "OPENSCRIBE_LLM_MODEL",
    "llm.api_key" => "OPENSCRIBE_LLM_API_KEY",
    "llm.base_url" => "OPENSCRIBE_LLM_BASE_URL",
    "stt.provider" => "OPENSCRIBE_STT_PROVIDER",
    "stt.model" => "OPENSCRIBE_STT_MODEL",
    "stt.api_key" => "OPENSCRIBE_STT_API_KEY",
    "stt.base_url" => "OPENSCRIBE_STT_BASE_URL"
  }.freeze

  # Settings API field name for each managed setting key.
  FIELDS = {
    "llm.provider" => "provider", "llm.model" => "model",
    "llm.api_key" => "api_key", "llm.base_url" => "base_url",
    "stt.provider" => "stt_provider", "stt.model" => "stt_model",
    "stt.api_key" => "stt_api_key", "stt.base_url" => "stt_base_url"
  }.freeze

  def self.values
    ENV_VARS.each_with_object({}) do |(key, var), managed|
      value = ENV[var].to_s.strip
      managed[key] = value if value.present?
    end
  end

  def self.managed?(key)
    values.key?(key)
  end

  def self.value(key)
    values[key]
  end

  # API field names that are locked, for example ["provider", "api_key"].
  def self.fields
    values.keys.map { |key| FIELDS.fetch(key) }
  end
end
