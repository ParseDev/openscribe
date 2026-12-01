class Setting < ApplicationRecord
  DEFAULTS = {
    "llm.provider" => "openai",
    "llm.template" => "soap",
    "llm.transcription_model" => "whisper-1"
  }.freeze

  def self.get(key, default = nil)
    find_by(key: key)&.value || default || DEFAULTS[key]
  end

  def self.put(key, value)
    row = find_or_initialize_by(key: key)
    if value.nil? || (value.respond_to?(:empty?) && value.empty?)
      row.destroy if row.persisted?
      nil
    else
      row.value = value.to_s.strip
      row.save!
      row.value
    end
  end

  # What the API may return: the raw key is NEVER exposed.
  def self.safe_view
    {
      "provider" => get("llm.provider"),
      "model" => get("llm.model"),
      "base_url" => public_base_url,
      "template" => get("llm.template"),
      "transcription_model" => get("llm.transcription_model"),
      "api_key_set" => get("llm.api_key").present?
    }
  end

  def self.public_base_url
    url = get("llm.base_url").presence
    LlmGateway.validate_base_url!(url) if url
    url
  rescue LlmGateway::Error
    nil
  end
  private_class_method :public_base_url
end
