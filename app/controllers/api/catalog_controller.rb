module Api
  class CatalogController < ApplicationController
    def show
      user = Current.user
      resolver = ProviderResolver.current
      providers = LlmCatalog.as_json(resolver.llm_providers(user))
      providers.each do |key, entry|
        entry["models"] = resolver.llm_models(user, key)
        entry["default"] = resolver.default_llm_model(user, key)
      end
      stt = Transcription.as_json(resolver.stt_providers(user))
      stt.each { |key, entry| entry["models"] = resolver.stt_models(user, key) }

      render json: {
        providers: providers,
        stt_providers: stt,
        managed: resolver.managed_fields(user),
        templates: NoteTemplates::TEMPLATES.transform_values { |t| { "label" => t["label"], "sections" => t["sections"] } }
      }
    end
  end
end
