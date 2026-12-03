module Api
  # Live transcription: the browser streams audio straight to the
  # speech-to-text provider and posts the finalized text back here.
  #
  #   POST  /api/visits/:visit_id/live_transcriptions
  #     => 201 { id, provider, url, api_key, model, config }  (short-lived key)
  #     => 200 { live: false } when the provider has no live API
  #   PATCH /api/visits/:visit_id/live_transcriptions/:id  { text, audio_seconds, separate }
  #     appends text to the visit transcript, reports new audio for metering
  #     => 200 { transcript }, or 402 once the account is out of credit
  class LiveTranscriptionsController < ApplicationController
    # A text update every few seconds while a visit is recording.
    UPDATES_PER_HOUR = 2_400

    before_action :set_visit
    rate_limit to: 60, within: 1.hour, only: :create, name: "live_start",
               by: -> { Current.user.id }, store: rate_limit_store,
               with: -> { render_rate_limited_json }
    rate_limit to: UPDATES_PER_HOUR, within: 1.hour, only: :update, name: "live_update",
               by: -> { Current.user.id }, store: rate_limit_store,
               with: -> { render_rate_limited_json }

    def create
      ProviderResolver.current.authorize!(Current.user, :transcribe)
      transcriber = Transcription.from_settings(Current.user)
      credentials = transcriber.live_session(reference: "user-#{Current.user.id}")
      unless credentials
        # Not an error: the browser records in segments instead.
        return render json: { live: false }
      end

      session = Current.user.live_transcriptions.create!(
        visit: @visit, provider: transcriber.provider, model: credentials[:model]
      )
      render json: credentials.merge(id: session.uuid, provider: transcriber.provider), status: :created
    rescue ProviderError => e
      render json: { error: e.message }, status: :unprocessable_entity
    end

    def update
      session = @visit.live_transcriptions.find_by!(uuid: params[:id].to_s, user: Current.user)
      text = params[:text].to_s
      audio_seconds = params[:audio_seconds].to_f

      @visit.with_lock do
        if text.present?
          current = @visit.transcript.to_s
          joiner = ActiveModel::Type::Boolean.new.cast(params[:separate]) && current.present? ? "\n\n" : ""
          addition = current.empty? ? text.lstrip : text
          @visit.update!(transcript: current + joiner + addition)
        end
        session.with_lock do
          seconds = session.unbilled_seconds(audio_seconds)
          if seconds.positive?
            session.update!(billed_seconds: session.billed_seconds + seconds)
            publish_usage(session, seconds)
          end
        end
      end

      ProviderResolver.current.authorize!(Current.user, :transcribe)
      render json: { transcript: @visit.transcript }
    rescue ProviderResolver::Denied => e
      render json: (e.details || {}).merge(error: e.message, transcript: @visit.transcript), status: e.status
    rescue ActiveRecord::RecordInvalid => e
      render json: { error: e.record.errors.full_messages.join(", ") }, status: :unprocessable_entity
    end

    private

    def set_visit
      @visit = Current.user.visits.find_by!(uuid: params[:visit_id].to_s)
    end

    def publish_usage(session, seconds)
      ActiveSupport::Notifications.instrument(
        Transcription::USAGE_EVENT,
        user_id: Current.user.id, provider: session.provider, model: session.model,
        duration_seconds: seconds, visit_id: @visit.id
      )
    rescue StandardError => e
      Rails.logger.warn("OpenScribe usage notification failed: #{e.class}")
    end
  end
end
