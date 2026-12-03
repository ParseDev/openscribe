module Api
  # The account's own note templates (built-ins are listed read-only).
  # Templates are always looked up through Current.user, so another account's
  # template answers 404 exactly like a missing one.
  class NoteTemplatesController < ApplicationController
    rate_limit to: 20, within: 1.hour, only: :draft, name: "template_draft",
               by: -> { Current.user.id }, store: rate_limit_store,
               with: -> { render_rate_limited_json }

    before_action :set_template, only: %i[show update destroy]

    def index
      templates = NoteTemplates.catalog(Current.user).map { |key, t| t.merge("key" => key) }
      render json: { templates: templates, default: Setting.get(Current.user, "llm.template") }
    end

    def show
      render json: @template.to_template
    end

    def create
      template = Current.user.note_templates.new(template_params)
      if template.save
        render json: template.to_template, status: :created
      else
        render_invalid(template)
      end
    end

    def update
      if @template.update(template_params)
        render json: @template.to_template
      else
        render_invalid(@template)
      end
    end

    # The account default never points at a deleted template: it falls back
    # to the SOAP note.
    def destroy
      default_reset = false
      NoteTemplate.transaction do
        if Setting.get(Current.user, "llm.template") == @template.key
          Setting.put(Current.user, "llm.template", nil)
          default_reset = true
        end
        @template.destroy!
      end
      render json: { deleted: true, default: Setting.get(Current.user, "llm.template"), default_reset: default_reset }
    end

    # POST /api/note_templates/draft { description, example? }
    # Returns an unsaved draft for the editor.
    def draft
      ProviderResolver.current.authorize!(Current.user, :generate)
      draft = TemplateDraft.generate(user: Current.user, description: params[:description],
                                     example: params[:example])
      render json: draft
    rescue ProviderError => e
      render json: { error: e.message }, status: :unprocessable_entity
    end

    private

    def set_template
      @template = Current.user.note_templates.find(NoteTemplate.id_from_key(params[:id]) || params[:id])
    end

    def template_params
      permitted = params.permit(:name, :description, :visit_prompt, sections: %i[title prompt])
      permitted = permitted.to_h
      permitted["sections"] = Array(permitted["sections"]) if permitted.key?("sections")
      permitted
    end

    def render_invalid(template)
      errors = template.field_errors
      render json: { error: errors.values.first || "Check the template.", errors: errors },
             status: :unprocessable_entity
    end
  end
end
