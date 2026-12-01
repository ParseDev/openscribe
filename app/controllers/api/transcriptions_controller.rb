module Api
  class TranscriptionsController < ApplicationController
    MAX_BYTES = 25.megabytes

    def create
      file = params.require(:audio)
      unless file.is_a?(ActionDispatch::Http::UploadedFile)
        return render json: { error: "multipart field 'audio' must be a file" }, status: :unprocessable_entity
      end
      if file.size.to_i > MAX_BYTES
        return render json: { error: "Audio too large (max 25 MB per chunk)." },
                      status: :unprocessable_entity
      end

      gateway = LlmGateway.from_settings
      text = gateway.transcribe(file.tempfile.path, filename: file.original_filename.presence || "audio.webm")

      result = { text: text }
      if params[:visit_id].present? && (visit = Visit.find_by(id: params[:visit_id]))
        visit.with_lock do
          visit.update!(transcript: [visit.transcript.presence, text.presence].compact.join("\n\n").strip)
        end
        result[:transcript] = visit.transcript
      end

      render json: result
    rescue LlmGateway::Error => e
      render json: { error: e.message }, status: :unprocessable_entity
    rescue ActionController::ParameterMissing
      render json: { error: "multipart field 'audio' required" }, status: :unprocessable_entity
    end
  end
end
