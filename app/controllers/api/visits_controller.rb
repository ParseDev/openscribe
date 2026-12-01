module Api
  class VisitsController < ApplicationController
    include ActionController::Live

    before_action :set_visit, only: %i[show update destroy generate]

    def index
      scope = Visit.order(occurred_at: :desc)
      if params[:q].present?
        q = "%#{Visit.sanitize_sql_like(params[:q].downcase)}%"
        scope = scope.where(
          "lower(patient_name) LIKE :q OR lower(provider_name) LIKE :q OR lower(specialty) LIKE :q",
          q: q
        )
      end
      render json: scope.limit(200).map { |visit| summary(visit) }
    end

    def show
      render json: payload(@visit)
    end

    def create
      visit = Visit.new(visit_params)
      visit.save!
      render json: payload(visit), status: :created
    rescue ActiveRecord::RecordInvalid => e
      render json: { errors: e.record.errors.full_messages }, status: :unprocessable_entity
    end

    def update
      @visit.update!(visit_params)
      render json: payload(@visit)
    rescue ActiveRecord::RecordInvalid => e
      render json: { errors: e.record.errors.full_messages }, status: :unprocessable_entity
    end

    def destroy
      @visit.destroy!
      head :no_content
    end

    # POST /api/visits/:id/generate — Server-Sent Events:
    #   event: section_start  data: {"key","title"}
    #   event: delta          data: {"key","text"}
    #   event: done           data: {"model"}
    #   event: error          data: {"message"}
    def generate
      if @visit.transcript.blank?
        return render json: { errors: ["Add a transcript first (record audio or paste text)."] },
                      status: :unprocessable_entity
      end

      gateway = LlmGateway.from_settings
      template_key = params[:template].presence || Setting.get("llm.template")

      response.headers["Content-Type"] = "text/event-stream"
      response.headers["Cache-Control"] = "no-cache, no-transform"
      response.headers["X-Accel-Buffering"] = "no"

      parser = SectionParser.new(
        template_key: template_key,
        on_section: ->(key, title) { sse("section_start", key: key, title: title) },
        on_delta: ->(key, text) { sse("delta", key: key, text: text) }
      )

      begin
        gateway.stream_chat(
          system: NoteTemplates.system_prompt(template_key: template_key, visit: @visit),
          user: @visit.transcript
        ) { |delta| parser.push(delta) }

        note = parser.finish
        @visit.update!(note: note, model_used: gateway.model, status: "in_review")
        sse("done", model: gateway.model)
      rescue => e
        Rails.logger.warn("OpenScribe generate failed: #{e.class}: #{e.message}")
        sse("error", message: e.message.to_s[0, 400])
      end
    ensure
      response.stream.close
    end

    private

    def set_visit
      @visit = Visit.find(params[:id])
    end

    def visit_params
      params.expect(visit: [
        :patient_name, :provider_name, :specialty, :occurred_at,
        :status, :transcript, :model_used, note: {}
      ])
    end

    def summary(visit)
      visit.as_json(only: %w[id patient_name provider_name specialty occurred_at
                             status model_used updated_at]).merge(
        "has_note" => visit.note.present?,
        "preview" => visit.note_sections.first&.dig("markdown").to_s[0, 120]
      )
    end

    def payload(visit)
      visit.as_json(only: %w[id patient_name provider_name specialty occurred_at
                             status transcript note model_used created_at updated_at])
    end

    def sse(event, data)
      response.stream.write("event: #{event}\ndata: #{JSON.generate(data)}\n\n")
    end
  end
end
