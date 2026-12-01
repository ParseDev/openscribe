class Setting < ApplicationRecord
  # Values are stored locally in this app's SQLite file. Nothing is ever sent
  # anywhere except directly to the LLM provider the user configured.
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
    key = get("llm.api_key")
    {
      "provider" => get("llm.provider"),
      "model" => get("llm.model"),
      "base_url" => get("llm.base_url"),
      "template" => get("llm.template"),
      "transcription_model" => get("llm.transcription_model"),
      "api_key_set" => key.present?,
      "api_key_hint" => key.present? && key.length > 4 ? "…" + key[-4..] : nil
    }
  end
end
