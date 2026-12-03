module Api
  class SettingsController < ApplicationController
    FIELDS = %i[provider model base_url template api_key transcription_model
                stt_provider stt_model stt_base_url stt_api_key].freeze
    LABELS = {
      "provider" => "The provider", "model" => "The model", "api_key" => "The API key",
      "base_url" => "The base URL", "stt_provider" => "The speech-to-text provider",
      "stt_model" => "The speech-to-text model", "stt_api_key" => "The speech-to-text API key",
      "stt_base_url" => "The speech-to-text base URL"
    }.freeze

    def show
      render json: view(Current.user)
    end

    def update
      user = Current.user
      permitted = params.require(:settings).permit(*FIELDS).to_h.symbolize_keys
      # Older clients send transcription_model; it is the speech-to-text model.
      legacy_model = permitted.delete(:transcription_model)
      permitted[:stt_model] = legacy_model if legacy_model && !permitted.key?(:stt_model)

      refuse_managed_changes!(permitted)
      drop_locked_fields!(user, permitted)
      Setting.transaction do
        update_llm(user, permitted)
        update_stt(user, permitted)
        update_template(user, permitted[:template]) if permitted.key?(:template)
      end

      render json: view(user)
    rescue ProviderError => e
      render json: { errors: [ e.message ] }, status: :unprocessable_entity
    end

    def test
      resolver.authorize!(Current.user, :test)
      LlmGateway.from_settings(Current.user).test_connection
      render json: { ok: true }
    rescue ProviderError => e
      render json: { ok: false, error: e.message }, status: :unprocessable_entity
    end

    private

    def resolver
      @resolver ||= ProviderResolver.current
    end

    def view(user)
      Setting.safe_view(user).merge("templates" => NoteTemplates.catalog(user), "stt_streaming" => streaming?(user))
    end

    # Whether recordings stream live (the browser asks for a stream session
    # only then; batch accounts never see a refused request).
    def streaming?(user)
      config = resolver.stt_config(user)
      Transcription.build(provider: config.provider, model: config.model, api_key: config.api_key,
                          base_url: config.base_url, trusted_base_url: config.trusted_base_url).streaming?
    rescue ProviderError
      false
    end

    # The default template is a built-in or one of this account's own.
    def update_template(user, key)
      key = key.to_s.strip
      return Setting.put(user, "llm.template", nil) if key.empty?
      raise ProviderError, "Choose one of your note templates." unless NoteTemplates.valid_key?(key, user: user)

      Setting.put(user, "llm.template", key)
    end

    # A managed value can be resubmitted unchanged (the UI may echo it), but
    # never replaced or cleared. Managed keys are never accepted at all.
    def refuse_managed_changes!(permitted)
      managed = ManagedSettings.values
      ManagedSettings::FIELDS.each do |key, field|
        next unless managed.key?(key) && permitted.key?(field.to_sym)

        value = permitted.delete(field.to_sym).to_s.strip
        next if value.empty?
        next if !field.end_with?("api_key") && value == managed[key]

        raise ProviderError, "#{LABELS.fetch(field)} is set by your administrator."
      end
    end

    # Fields a custom resolver locks for this user are ignored, since the
    # resolver supplies their values.
    def drop_locked_fields!(user, permitted)
      (resolver.managed_fields(user) - ManagedSettings.fields).each { |field| permitted.delete(field.to_sym) }
    end

    def update_llm(user, permitted)
      stored_provider = Setting.get(user, "llm.provider")
      current_provider = resolver.llm_config(user).provider
      provider = permitted[:provider].presence || current_provider
      raise ProviderError, "Unknown provider." unless LlmCatalog.spec(provider)

      LlmGateway.ensure_provider_available!(provider, managed: ManagedSettings.managed?("llm.provider"))
      resolver.permit_llm!(user, provider: provider, model: permitted[:model])

      provider_changed = permitted.key?(:provider) && provider != stored_provider
      if provider_changed
        permitted[:model] = nil unless permitted.key?(:model)
        permitted[:base_url] = nil unless permitted.key?(:base_url)
      end

      model = permitted[:model].to_s.strip
      if model.present? && !LlmCatalog.valid_model?(provider, model)
        raise ProviderError, "Enter a valid model ID."
      end

      url_changed = false
      if permitted.key?(:base_url)
        permitted[:base_url] = permitted[:base_url].to_s.strip.presence
        permitted[:base_url] = nil unless LlmCatalog.accepts_base_url?(provider)
        NetworkGuard.validate_base_url!(permitted[:base_url]) if permitted[:base_url]
        url_changed = permitted[:base_url] != Setting.get(user, "llm.base_url")
      end

      # A stored credential belongs to the previous provider and endpoint.
      key = permitted.delete(:api_key).to_s.strip
      case
      when key == "clear" then Setting.put(user, "llm.api_key", nil)
      when key.present?
        raise ProviderError, "Enter an API key without control characters." if key.match?(/[[:cntrl:]]/)
        Setting.put(user, "llm.api_key", key)
      when provider_changed || (LlmCatalog.accepts_base_url?(provider) && url_changed)
        Setting.put(user, "llm.api_key", nil)
      end

      Setting.put(user, "llm.provider", provider) if provider_changed
      Setting.put(user, "llm.model", permitted[:model]) if permitted.key?(:model)
      Setting.put(user, "llm.base_url", permitted[:base_url]) if permitted.key?(:base_url)
    end

    def update_stt(user, permitted)
      current = resolver.stt_config(user).provider
      provider = permitted[:stt_provider].presence || current
      raise ProviderError, "Unknown speech-to-text provider." unless Transcription.spec(provider)

      resolver.permit_stt!(user, provider: provider, model: permitted[:stt_model])
      changed = permitted.key?(:stt_provider) && provider != Setting.get(user, "stt.provider")
      if changed && provider != current
        permitted[:stt_model] = nil unless permitted.key?(:stt_model)
        permitted[:stt_base_url] = nil unless permitted.key?(:stt_base_url)
      end

      model = permitted[:stt_model].to_s.strip
      if model.present? && !Transcription.valid_model?(provider, model)
        raise ProviderError, "Enter a valid speech-to-text model ID."
      end

      url_changed = false
      if permitted.key?(:stt_base_url)
        permitted[:stt_base_url] = permitted[:stt_base_url].to_s.strip.presence
        permitted[:stt_base_url] = nil unless Transcription.accepts_base_url?(provider)
        NetworkGuard.validate_base_url!(permitted[:stt_base_url]) if permitted[:stt_base_url]
        url_changed = permitted[:stt_base_url] != Setting.get(user, "stt.base_url")
      end

      key = permitted.delete(:stt_api_key).to_s.strip
      case
      when key == "clear" then Setting.put(user, "stt.api_key", nil)
      when key.present?
        raise ProviderError, "Enter an API key without control characters." if key.match?(/[[:cntrl:]]/)
        Setting.put(user, "stt.api_key", key)
      when (changed && provider != current) || url_changed
        Setting.put(user, "stt.api_key", nil)
      end

      Setting.put(user, "stt.provider", provider) if changed
      if permitted.key?(:stt_model)
        Setting.put(user, "stt.model", permitted[:stt_model])
        Setting.put(user, "llm.transcription_model", nil)
      end
      Setting.put(user, "stt.base_url", permitted[:stt_base_url]) if permitted.key?(:stt_base_url)
    end
  end
end
