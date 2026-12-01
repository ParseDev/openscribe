module Api
  class CatalogController < ApplicationController
    def show
      render json: {
        providers: LlmCatalog.as_json,
        templates: NoteTemplates::TEMPLATES.transform_values { |t| { "label" => t["label"], "sections" => t["sections"] } }
      }
    end
  end
end
