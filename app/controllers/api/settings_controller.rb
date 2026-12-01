module Api
  class SettingsController < ApplicationController
    def show
      render json: Setting.safe_view
    end

    def update
      permitted = params.require(:settings).permit(
        :provider, :model, :base_url, :template, :transcription_model, :api_key
      )

      Setting.transaction do
        current_provider = Setting.get("llm.provider")
        provider = permitted.fetch(:provider, current_provider)
        unless LlmGateway::PROVIDERS.include?(provider)
          raise LlmGateway::Error, "Unknown provider."
        end

        provider_changed = provider != current_provider
        permitted[:model] = nil if provider_changed && !permitted.key?(:model)
        model = permitted[:model].to_s.strip
        if model.present? && !LlmCatalog.valid_model?(provider, model)
          raise LlmGateway::Error, "Choose a model from the provider catalog."
        end

        url_changed = false
        if permitted.key?(:base_url)
          permitted[:base_url] = permitted[:base_url].to_s.strip.presence
          LlmGateway.validate_base_url!(permitted[:base_url]) if permitted[:base_url]
          url_changed = permitted[:base_url] != Setting.get("llm.base_url")
        end

        key = permitted.delete(:api_key).to_s.strip
        # A stored credential belongs to the previous provider and endpoint.
        case
        when key == "clear" then Setting.put("llm.api_key", nil)
        when key.present? then Setting.put("llm.api_key", key)
        when provider_changed || (provider == "openai_compatible" && url_changed)
          Setting.put("llm.api_key", nil)
        end

        permitted.each { |name, value| Setting.put("llm.#{name}", value) }
      end

      render json: Setting.safe_view
    rescue LlmGateway::Error => e
      render json: { errors: [e.message] }, status: :unprocessable_entity
    end

    def test
      LlmGateway.from_settings.test_connection
      render json: { ok: true }
    rescue LlmGateway::Error => e
      render json: { ok: false, error: e.message }, status: :unprocessable_entity
    end
  end
end
