module Api
  # POST /api/visits/:visit_id/transcriptions appends a recorded segment to the
  # visit's transcript; POST /api/transcriptions only transcribes.
  class TranscriptionsController < ApplicationController
    MAX_BYTES = 25.megabytes
    # Recordings upload a short segment every ~20 seconds while the visit
    # runs, so a busy clinic sends a few hundred segments an hour.
    SEGMENTS_PER_HOUR = 360

    rate_limit to: SEGMENTS_PER_HOUR, within: 1.hour, only: :create, name: "transcribe",
               by: -> { Current.user.id }, store: rate_limit_store,
               with: -> { render_rate_limited_json }

    def create
      file = params.require(:audio)
      unless file.is_a?(ActionDispatch::Http::UploadedFile)
        return render json: { error: "multipart field 'audio' must be a file" }, status: :unprocessable_entity
      end
      if file.size.to_i > MAX_BYTES
        return render json: { error: "Audio too large (max 25 MB per chunk)." },
                      status: :unprocessable_entity
      end

      # Resolve the visit before calling the provider so a foreign or missing
      # visit never costs a transcription.
      visit = Current.user.visits.find_by!(uuid: params[:visit_id].to_s) if params[:visit_id].present?

      ProviderResolver.current.authorize!(Current.user, :transcribe)
      transcriber = Transcription.from_settings(Current.user)
      transcriber.usage_metadata = { visit_id: visit&.id } if visit && transcriber.respond_to?(:usage_metadata=)
      transcribed = transcriber.transcribe(file.tempfile.path,
                                           filename: file.original_filename.presence || "audio.webm",
                                           language: params[:language].presence)
      text = transcribed.respond_to?(:text) ? transcribed.text.to_s : transcribed.to_s

      result = { text: text }
      if transcribed.respond_to?(:duration_seconds) && transcribed.duration_seconds
        result[:duration_seconds] = transcribed.duration_seconds
      end
      if visit
        visit.with_lock do
          visit.update!(transcript: [visit.transcript.presence, text.presence].compact.join("\n\n").strip)
        end
        result[:transcript] = visit.transcript
      end

      render json: result
    rescue ActiveRecord::RecordNotFound
      render json: { error: "Visit not found." }, status: :not_found
    rescue ActiveRecord::RecordInvalid => e
      render json: { error: e.record.errors.full_messages.join(", ") }, status: :unprocessable_entity
    rescue ProviderError => e
      render json: { error: e.message }, status: :unprocessable_entity
    rescue ActionController::ParameterMissing
      render json: { error: "multipart field 'audio' required" }, status: :unprocessable_entity
    end
  end
end
