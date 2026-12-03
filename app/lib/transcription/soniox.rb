module Transcription
  # Soniox async REST API: upload the file, create a transcription, poll until
  # it completes, fetch the transcript, then delete both the transcription and
  # the file so no audio or text stays with the provider.
  # https://soniox.com/docs/stt/async/async-transcription
  class Soniox < Base
    API = "https://api.soniox.com/v1".freeze
    WEBSOCKET = "wss://stt-rt.soniox.com/transcribe-websocket".freeze
    # A browser session may run this long on one temporary key.
    MAX_SESSION_SECONDS = 4 * 3600

    # Real-time models (stt-rt-*) stream; async models upload in chunks.
    def streaming?
      base_url.nil? && Transcription.streaming_model?(provider, model)
    end

    # https://soniox.com/docs/stt/api-reference/auth/create_temporary_api_key
    # https://soniox.com/docs/stt/rt/real-time-transcription
    def streaming_session(language: nil)
      raise Error, "This Soniox model does not stream live." unless streaming?

      language = streaming_language(language)
      api = Streaming.http_base(API, "/soniox/v1")
      minted = request_json(:post, "#{api}/auth/temporary-api-key", headers: auth, expect: [ 200, 201 ], json: {
        usage_type: "transcribe_websocket", expires_in_seconds: Streaming::TOKEN_TTL,
        max_session_duration_seconds: MAX_SESSION_SECONDS,
        client_reference_id: ("user-#{user_id}" if user_id)
      }.compact)
      temporary_key = minted&.dig("api_key")
      unless temporary_key.is_a?(String) && temporary_key.match?(/\A[\w.:-]{8,512}\z/)
        raise Error, "The provider did not return a streaming key."
      end

      # Soniox reads the key from the first message, not the URL or headers.
      config = {
        api_key: temporary_key, model: model, audio_format: "pcm_s16le", sample_rate: Streaming::SAMPLE_RATE, num_channels: 1,
        enable_speaker_diarization: true, enable_endpoint_detection: true
      }
      config[:language_hints] = [ language.split("-").first ] if language
      {
        provider: provider, model: model,
        ws_url: Streaming.ws_base(WEBSOCKET, "/soniox/transcribe-websocket"),
        protocols: [], config: config,
        expires_at: expiry_from(minted["expires_at"], Streaming::TOKEN_TTL).iso8601,
        sample_rate: Streaming::SAMPLE_RATE, keepalive_ms: Streaming::KEEPALIVE_MS
      }
    end

    private

    # Uploads always use an async model: a real-time model chosen for live
    # streaming falls back to the async one when a recording goes batch.
    def batch_model
      Transcription.streaming_model?(provider, model) ? Transcription.spec(provider).dig("streaming", "batch_model") : model
    end

    def perform(bytes, filename:, language:)
      file_id = nil
      transcription_id = nil
      begin
        upload = request_json(:post, "#{API}/files", headers: auth,
                                                     form: [ [ "file", *multipart_file(bytes, filename) ] ])
        file_id = upload&.dig("id") or raise Error, "The provider did not accept the audio file."

        config = { model: batch_model, file_id: file_id, enable_speaker_diarization: true }
        config[:language_hints] = [ language.split("-").first ] if language
        created = request_json(:post, "#{API}/transcriptions", headers: auth, json: config)
        transcription_id = created&.dig("id") or raise Error, "The provider did not start the transcription."

        status = poll_until("transcription") do
          current = request_json(:get, "#{API}/transcriptions/#{transcription_id}", headers: auth, expect: [ 200 ])
          case current&.dig("status")
          when "completed" then current
          when "error" then raise Error, "The speech-to-text provider could not transcribe this audio."
          end
        end

        transcript = request_json(:get, "#{API}/transcriptions/#{transcription_id}/transcript",
                                  headers: auth, expect: [ 200 ])
        duration_ms = status["audio_duration_ms"]
        [ render_tokens(Array(transcript&.dig("tokens"))), (duration_ms / 1000.0 if duration_ms.is_a?(Numeric)) ]
      ensure
        cleanup("transcriptions", transcription_id)
        cleanup("files", file_id)
      end
    end

    def auth
      { "authorization" => "Bearer #{api_key}" }
    end

    # Tokens carry their own leading spaces; group them into speaker turns.
    def render_tokens(tokens)
      tokens = tokens.select { |token| token.is_a?(Hash) && token["text"].is_a?(String) }
      tokens = tokens.reject { |token| token["translation_status"] == "translation" }
      return tokens.map { |token| token["text"] }.join.strip unless tokens.any? { |token| token["speaker"] }

      segments = []
      tokens.each do |token|
        if segments.any? && segments.last[0] == token["speaker"]
          segments.last[1] << token["text"]
        else
          segments << [ token["speaker"], +token["text"] ]
        end
      end
      format_speakers(segments)
    end

    def cleanup(kind, id)
      return unless id

      request_json(:delete, "#{API}/#{kind}/#{id}", headers: auth, expect: [ 200, 202, 204, 404 ])
    rescue ProviderError => e
      Rails.logger.warn("OpenScribe could not delete Soniox #{kind.singularize}: #{e.message}")
    end
  end
end
