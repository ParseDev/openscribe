module Api
  class TranscriptionsController < ApplicationController
    MAX_BYTES = 25.megabytes

    def create
      file = params.require(:audio)
      if file.size.to_i > MAX_BYTES
        return render json: { error: "Audio too large (max 25 MB per chunk)." },
                      status: :unprocessable_entity
      end

      gateway = LlmGateway.from_settings
      text = gateway.transcribe(file.tempfile.path, filename: file.original_filename.presence || "audio.webm")

      if params[:visit_id].present? && (visit = Visit.find_by(id: params[:visit_id]))
        visit.update!(transcript: [visit.transcript.presence, text.presence].compact.join("\n\n").strip)
      end

      render json: { text: text }
    rescue LlmGateway::Error => e
      render json: { error: e.message }, status: :unprocessable_entity
    rescue ActionController::ParameterMissing
      render json: { error: "multipart field 'audio' required" }, status: :unprocessable_entity
    end
  end
end
