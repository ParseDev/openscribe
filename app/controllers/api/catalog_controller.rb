module Api
  class CatalogController < ApplicationController
    def show
      providers = LlmCatalog.as_json.select { |key, _| LlmGateway.provider_available?(key.to_s) }
      render json: {
        providers: providers,
        templates: NoteTemplates::TEMPLATES.transform_values { |t| { "label" => t["label"], "sections" => t["sections"] } }
      }
    end
  end
end
