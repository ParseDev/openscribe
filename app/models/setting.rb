# Per-account key/value settings. Values (including the provider API key) are
# encrypted at rest with Active Record encryption.
class Setting < ApplicationRecord
  DEFAULTS = {
    "llm.provider" => "openai",
    "llm.template" => "soap",
    "llm.transcription_model" => "whisper-1"
  }.freeze

  belongs_to :user

  encrypts :value

  validates :key, presence: true, uniqueness: { scope: :user_id }

  def self.get(user, key, default = nil)
    user.settings.find_by(key: key)&.value || default || DEFAULTS[key]
  end

  def self.put(user, key, value)
    row = user.settings.find_or_initialize_by(key: key)
    if value.nil? || (value.respond_to?(:empty?) && value.empty?)
      row.destroy if row.persisted?
      nil
    else
      row.value = value.to_s.strip
      row.save!
      row.value
    end
  end

  # Every stored value for a user, with defaults filled in.
  def self.values_for(user)
    DEFAULTS.merge(user.settings.pluck(:key, :value).to_h.compact)
  end

  # What the API may return: the raw key is NEVER exposed.
  def self.safe_view(user)
    values = values_for(user)
    {
      "provider" => values["llm.provider"],
      "model" => values["llm.model"],
      "base_url" => public_base_url(values["llm.base_url"]),
      "template" => values["llm.template"],
      "transcription_model" => values["llm.transcription_model"],
      "api_key_set" => values["llm.api_key"].present?
    }
  end

  def self.public_base_url(url)
    url = url.presence
    LlmGateway.validate_base_url_format!(url) if url
    url
  rescue LlmGateway::Error
    nil
  end
  private_class_method :public_base_url
end
