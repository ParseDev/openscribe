# Per-account key/value settings. Values (including provider API keys) are
# encrypted at rest with Active Record encryption.
#
# Keys: llm.provider, llm.model, llm.api_key, llm.base_url, llm.template,
# stt.provider, stt.model, stt.api_key, stt.base_url (and the legacy
# llm.transcription_model, read as the speech-to-text model when no stt.model
# is stored).
class Setting < ApplicationRecord
  DEFAULTS = {
    "llm.provider" => "openai",
    "llm.template" => "soap"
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

  # Every value the account stored, with defaults filled in. Administrator
  # managed values are applied by ProviderResolver, not here.
  def self.values_for(user)
    DEFAULTS.merge(user.settings.pluck(:key, :value).to_h.compact)
  end

  # What the API may return: raw keys are NEVER exposed.
  def self.safe_view(user, resolver: ProviderResolver.current)
    stored = values_for(user)
    managed = ManagedSettings.values
    llm = resolver.llm_config(user)
    stt = resolver.stt_config(user)
    locked = resolver.managed_fields(user)
    {
      "provider" => llm.provider,
      "model" => locked.include?("model") ? llm.model : stored["llm.model"],
      "base_url" => public_base_url(llm.base_url),
      "template" => stored["llm.template"],
      "api_key_set" => llm.api_key.present?,
      "stt_provider" => stt.provider,
      "stt_model" => locked.include?("stt_model") ? stt.model : (stored["stt.model"] || stored["llm.transcription_model"]),
      "stt_base_url" => public_base_url(managed["stt.base_url"] || stored["stt.base_url"]),
      "stt_api_key_set" => (locked.include?("stt_api_key") ? stt.api_key : stored["stt.api_key"]).present?,
      "stt_uses_llm_key" => stt.reuses_llm_key == true,
      # Kept for older clients: the effective speech-to-text model.
      "transcription_model" => stt.model,
      "managed" => locked
    }
  end

  def self.public_base_url(url)
    url = url.presence
    NetworkGuard.validate_base_url_format!(url) if url
    url
  rescue ProviderError
    nil
  end
  private_class_method :public_base_url
end
