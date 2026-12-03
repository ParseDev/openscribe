module Api
  # Live speech-to-text. The browser asks for a session, then opens the
  # provider's WebSocket itself with the short-lived credential in the answer;
  # the account's provider key never leaves the server. See Transcription for
  # how streamed seconds are metered.
  class StreamSessionsController < ApplicationController
    # One mint per connection, including reconnects after a dropped socket.
    SESSIONS_PER_HOUR = 240

    rate_limit to: SESSIONS_PER_HOUR, within: 1.hour, only: :create, name: "stream_session",
               by: -> { Current.user.id }, store: rate_limit_store,
               with: -> { render_rate_limited_json }

    # POST /api/transcriptions/stream_session { visit_id, language? }
    def create
      visit = Current.user.visits.find(params.require(:visit_id))
      ProviderResolver.current.authorize!(Current.user, :transcribe)
      transcriber = Transcription.from_settings(Current.user)
      unless transcriber.respond_to?(:streaming?) && transcriber.streaming?
        return render json: { error: "This speech-to-text provider does not stream live.", streaming: false },
                      status: :unprocessable_entity
      end

      StreamSession.finish_stale!(Current.user)
      info = transcriber.streaming_session(language: params[:language].presence)
      session = Current.user.stream_sessions.create!(
        visit: visit, provider: info[:provider], model: info[:model], expires_at: info[:expires_at],
        last_activity_at: Time.current
      )
      response.headers["Cache-Control"] = "no-store"
      render json: info.merge(session_id: session.id), status: :created
    rescue ActionController::ParameterMissing
      render json: { error: "visit_id is required." }, status: :unprocessable_entity
    rescue ProviderError => e
      render json: { error: e.message }, status: :unprocessable_entity
    end

    # POST /api/transcriptions/stream_session/:id/finish { seconds }
    # Idempotent: a second report returns the first metered value.
    def finish
      session = Current.user.stream_sessions.find(params[:id])
      seconds = session.finish!(reported: params[:seconds])
      render json: { session_id: session.id, metered_seconds: seconds }
    end
  end
end
