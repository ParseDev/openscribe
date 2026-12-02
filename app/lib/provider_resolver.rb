# Decides which chat and speech-to-text provider, model, endpoint and key a
# user's request runs with, and which providers and models they may pick.
#
# The default reads the account's own settings, with administrator-managed
# values (ManagedSettings) taking precedence. Another deployment can restrict
# or override models per user (for example by plan) without patching core
# code: subclass ProviderResolver, override any public method, and point
# OpenScribe at it from an initializer:
#
#   Rails.application.config.x.openscribe.provider_resolver = "PlanProviderResolver"
#
# Raise ProviderError from permit_llm!/permit_stt! to refuse a choice; the
# message is shown to the user.
class ProviderResolver
  LlmConfig = Struct.new(:provider, :model, :api_key, :base_url, :trusted_base_url, keyword_init: true)
  SttConfig = Struct.new(:provider, :model, :api_key, :base_url, :trusted_base_url, :reuses_llm_key,
                         keyword_init: true)

  def self.current
    configured = Rails.configuration.x.openscribe.provider_resolver
    klass = case configured
    when nil, "" then self
    when String then configured.constantize
    else configured
    end
    klass.is_a?(Class) ? klass.new : klass
  end

  # ---- Chat ---------------------------------------------------------------

  def llm_config(user)
    stored = Setting.values_for(user)
    managed = ManagedSettings.values
    provider = managed["llm.provider"] || stored["llm.provider"]
    base_url = managed["llm.base_url"] ||
               (stored["llm.base_url"] if LlmCatalog.accepts_base_url?(provider))
    LlmConfig.new(
      provider: provider,
      model: managed["llm.model"] || stored["llm.model"].presence || LlmCatalog.default_model(provider),
      api_key: managed["llm.api_key"] || stored["llm.api_key"],
      base_url: base_url.presence,
      trusted_base_url: managed.key?("llm.base_url") || (managed.key?("llm.provider") && base_url.blank?)
    )
  end

  # Provider keys the user may choose from, in display order.
  def llm_providers(_user)
    managed = ManagedSettings.value("llm.provider")
    return [managed] if managed && LlmCatalog.spec(managed)

    LlmCatalog.provider_keys.select { |key| LlmGateway.provider_available?(key) }
  end

  # Model IDs offered for a provider. Override to narrow the list.
  def llm_models(_user, provider)
    managed = ManagedSettings.value("llm.model")
    return [managed] if managed

    LlmCatalog.models(provider)
  end

  # Raise ProviderError to refuse a provider or model for this user.
  def permit_llm!(user, provider:, model:)
    unless llm_providers(user).include?(provider.to_s) || ManagedSettings.value("llm.provider") == provider.to_s
      raise ProviderError, "That provider is not available on this server."
    end
  end

  # ---- Speech to text -----------------------------------------------------

  def stt_config(user)
    stored = Setting.values_for(user)
    managed = ManagedSettings.values
    llm = llm_config(user)

    provider = managed["stt.provider"] || stored["stt.provider"] ||
               (llm.provider == "openai_compatible" ? "openai_compatible" : "openai")
    api_key = managed["stt.api_key"] || stored["stt.api_key"]
    base_url = managed["stt.base_url"] || (stored["stt.base_url"] if Transcription.accepts_base_url?(provider))
    trusted = managed.key?("stt.base_url")

    # Reuse the chat credentials for the same OpenAI-format provider (the
    # "use my OpenAI key" default), as long as no other endpoint was chosen.
    reuses = api_key.blank? && Transcription.openai_format?(provider) && llm.provider == provider &&
             (provider == "openai" || base_url.blank? || base_url == llm.base_url)
    if reuses
      api_key = llm.api_key
      if base_url.blank?
        base_url = llm.base_url
        trusted = llm.trusted_base_url
      end
    end

    legacy_model = stored["llm.transcription_model"] if Transcription.openai_format?(provider)
    SttConfig.new(
      provider: provider,
      model: managed["stt.model"] || stored["stt.model"].presence || legacy_model.presence ||
             Transcription.default_model(provider),
      api_key: api_key,
      base_url: base_url.presence,
      trusted_base_url: trusted,
      reuses_llm_key: reuses && api_key.present?
    )
  end

  def stt_providers(_user)
    managed = ManagedSettings.value("stt.provider")
    return [managed] if managed && Transcription.spec(managed)

    Transcription.provider_keys
  end

  def stt_models(_user, provider)
    managed = ManagedSettings.value("stt.model")
    return [managed] if managed

    Transcription.models(provider)
  end

  def permit_stt!(user, provider:, model:)
    unless stt_providers(user).include?(provider.to_s) || ManagedSettings.value("stt.provider") == provider.to_s
      raise ProviderError, "That speech-to-text provider is not available on this server."
    end
  end
end
