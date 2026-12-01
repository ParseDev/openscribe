module Api
  class SettingsController < ApplicationController
    def show
      render json: Setting.safe_view
    end

    def update
      permitted = params.require(:settings).permit(
        :provider, :model, :base_url, :template, :transcription_model, :api_key
      )

      if permitted[:api_key] == "clear"
        Setting.put("llm.api_key", nil)
        permitted.delete(:api_key)
      elsif !permitted.key?(:api_key) || permitted[:api_key].to_s.strip.empty?
        # Blank/absent key means "keep whatever is stored".
        permitted.delete(:api_key)
      end

      if permitted[:provider] && !LlmGateway::PROVIDERS.include?(permitted[:provider])
        return render json: { errors: ["Unknown provider"] }, status: :unprocessable_entity
      end

      permitted.each { |name, value| Setting.put("llm.#{name}", value) }
      render json: Setting.safe_view
    end

    def test
      LlmGateway.from_settings.test_connection
      render json: { ok: true }
    rescue LlmGateway::Error => e
      render json: { ok: false, error: e.message }, status: :unprocessable_entity
    end
  end
end
