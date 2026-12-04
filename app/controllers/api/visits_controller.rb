module Api
  class VisitsController < ApplicationController
    include ActionController::Live

    # ActionController::Live runs actions in a child thread and Current is
    # reset when the parent request finishes, which can happen while a note is
    # still streaming. Capture the user up front and never read Current after.
    before_action :set_user
    before_action :set_visit, only: %i[show update destroy generate]

    class PatientNotFound < StandardError; end
    rate_limit to: 30, within: 1.hour, only: :generate, name: "generate",
               by: -> { @user.id }, store: rate_limit_store,
               with: -> { render_rate_limited_json }

    def index
      scope = @user.visits.includes(:patient).order(occurred_at: :desc)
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
      visit = @user.visits.new(visit_attributes)
      visit.save!
      render json: payload(visit), status: :created
    rescue ActiveRecord::RecordInvalid => e
      render json: { errors: e.record.errors.full_messages }, status: :unprocessable_entity
    rescue PatientNotFound
      render json: { errors: ["Patient not found"] }, status: :unprocessable_entity
    end

    def update
      @visit.update!(visit_attributes)
      render json: payload(@visit)
    rescue ActiveRecord::RecordInvalid => e
      render json: { errors: e.record.errors.full_messages }, status: :unprocessable_entity
    rescue PatientNotFound
      render json: { errors: ["Patient not found"] }, status: :unprocessable_entity
    end

    def destroy
      @visit.destroy!
      head :no_content
    end

    # POST /api/visits/:id/note — (re)writes the note and streams Server-Sent Events:
    #   event: section_start  data: {"key","title"}
    #   event: delta          data: {"key","text"}
    #   event: done           data: {"model"}
    #   event: error          data: {"message"}
    def generate
      if @visit.transcript.blank?
        return render json: { errors: [ "Add a transcript first (record audio or paste text)." ] },
                      status: :unprocessable_entity
      end

      begin
        ProviderResolver.current.authorize!(@user, :generate)
        gateway = LlmGateway.from_settings(@user)
        gateway.usage_metadata = { visit_id: @visit.id } if gateway.respond_to?(:usage_metadata=)
      rescue ProviderResolver::Denied => e
        return render_denied(e)
      rescue LlmGateway::Error => e
        return render json: { errors: [ e.message ] }, status: :unprocessable_entity
      end
      requested_key = params[:template].presence || @visit.note&.dig("template").presence ||
                      Setting.get(@user, "llm.template")
      # Unknown keys and other accounts' templates fall back to SOAP.
      template = NoteTemplates[requested_key, @user]
      template_key = template["key"]
      section_key = params[:section_key].presence

      response.headers["Content-Type"] = "text/event-stream"
      response.headers["Cache-Control"] = "no-store, no-transform"
      response.headers["X-Accel-Buffering"] = "no"

      target_section =
        if section_key
          @visit.note_sections.find { |s| s["key"] == section_key } ||
            template["sections"].find { |s| s["key"] == section_key } ||
            { "key" => section_key, "title" => section_key.tr("_", " ").capitalize }
        end

      parser = SectionParser.new(
        template: template,
        section: target_section,
        on_section: ->(key, title) { sse("section_start", key: key, title: title) },
        on_delta: ->(key, text) { sse("delta", key: key, text: text) }
      )

      transcript = @visit.transcript
      existing_note = @visit.note
      begin
        gateway.stream_chat(
          system: NoteTemplates.system_prompt(
            template: template,
            visit: @visit,
            section_title: target_section&.dig("title")
          ),
          user: transcript
        ) { |delta| parser.push(delta) }

        generated = parser.finish
        if generated["sections"].none? { |section| section["markdown"].present? }
          raise LlmGateway::Error, "The provider returned an empty note. Try generating again."
        end
        note =
          if target_section
            merge_single_section(existing_note, template_key, generated["sections"].first)
          else
            generated
          end
        @visit.with_lock do
          if @visit.transcript != transcript || @visit.note != existing_note
            raise LlmGateway::Error, "The visit changed during generation. Try generating again."
          end
          @visit.update!(note: note, model_used: gateway.model, status: "in_review")
        end
        sse("done", model: gateway.model)
      rescue ActionController::Live::ClientDisconnected
        # The browser stopped reading the stream.
      rescue LlmGateway::Error => e
        sse("error", message: e.message)
      rescue => e
        Rails.logger.warn("OpenScribe generate failed: #{e.class}")
        sse("error", message: "Could not save the generated note. Try again.")
      end
    ensure
      response.stream.close
    end

    private

    def set_user
      @user = Current.user
    end

    def set_visit
      @visit = @user.visits.find_by!(uuid: params[:id].to_s)
    end

    # patient_id in the API is the patient's UUID; an id the user does not own
    # is reported like a missing one.
    def visit_attributes
      attrs = visit_params
      return attrs unless attrs.key?(:patient_id)

      patient_uuid = attrs.delete(:patient_id).presence
      attrs[:patient] = patient_uuid && (@user.patients.find_by(uuid: patient_uuid.to_s) || raise(PatientNotFound))
      attrs
    end

    def visit_params
      params.expect(visit: [
        :patient_id, :patient_name, :provider_name, :specialty, :occurred_at,
        :status, :transcript, :model_used, note: {}
      ])
    end

    def summary(visit)
      visit.as_json(only: %w[patient_name provider_name specialty occurred_at
                             status model_used updated_at]).merge(
        public_ids(visit),
        "has_note" => visit.note.present?,
        "preview" => visit.note_sections.first&.dig("markdown").to_s[0, 120]
      )
    end

    def payload(visit)
      visit.as_json(only: %w[patient_name provider_name specialty occurred_at
                             status transcript note model_used created_at updated_at]).merge(public_ids(visit))
    end

    def public_ids(visit)
      { "id" => visit.uuid, "patient_id" => visit.patient&.uuid }
    end

    def sse(event, data)
      response.stream.write("event: #{event}\ndata: #{JSON.generate(data)}\n\n")
    end

    def merge_single_section(existing_note, template_key, updated)
      sections = Array(existing_note&.dig("sections")).dup
      idx = sections.index { |s| s["key"] == updated["key"] }
      if idx
        sections[idx] = updated
      else
        sections << updated
      end
      { "template" => existing_note&.dig("template") || template_key, "sections" => sections }
    end
  end
end
