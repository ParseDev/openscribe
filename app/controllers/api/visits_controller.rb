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

      begin
        gateway = LlmGateway.from_settings
      rescue LlmGateway::Error => e
        return render json: { errors: [e.message] }, status: :unprocessable_entity
      end
      template_key = params[:template].presence || @visit.note&.dig("template").presence || Setting.get("llm.template")
      section_key = params[:section_key].presence

      response.headers["Content-Type"] = "text/event-stream"
      response.headers["Cache-Control"] = "no-cache, no-transform"
      response.headers["X-Accel-Buffering"] = "no"

      target_section =
        if section_key
          @visit.note_sections.find { |s| s["key"] == section_key } ||
            NoteTemplates.sections(template_key).find { |s| s["key"] == section_key } ||
            { "key" => section_key, "title" => section_key.tr("_", " ").capitalize }
        end

      parser = SectionParser.new(
        template_key: template_key,
        on_section: ->(key, title) {
          emit_key = target_section ? target_section["key"] : key
          emit_title = target_section ? target_section["title"] : title
          sse("section_start", key: emit_key, title: emit_title)
        },
        on_delta: ->(key, text) {
          emit_key = target_section ? target_section["key"] : key
          sse("delta", key: emit_key, text: text)
        }
      )

      begin
        gateway.stream_chat(
          system: NoteTemplates.system_prompt(
            template_key: template_key,
            visit: @visit,
            section_title: target_section&.dig("title")
          ),
          user: @visit.transcript
        ) { |delta| parser.push(delta) }

        generated = parser.finish
        note =
          if target_section
            merge_single_section(@visit.note, template_key, target_section, generated)
          else
            generated
          end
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

    def merge_single_section(existing_note, template_key, target_section, generated)
      new_markdown = generated["sections"].map { |s| s["markdown"] }.reject(&:blank?).join("\n\n").strip
      sections = Array(existing_note.is_a?(Hash) ? existing_note["sections"] : nil).map(&:dup)
      idx = sections.index { |s| s["key"] == target_section["key"] }
      updated = { "key" => target_section["key"], "title" => target_section["title"], "markdown" => new_markdown }
      if idx
        sections[idx] = updated
      else
        sections << updated
      end
      { "template" => (existing_note.is_a?(Hash) ? existing_note["template"] : nil) || template_key, "sections" => sections }
    end
  end
end
