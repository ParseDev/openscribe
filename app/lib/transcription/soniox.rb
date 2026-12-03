module Transcription
  # Soniox async REST API: upload the file, create a transcription, poll until
  # it completes, fetch the transcript, then delete both the transcription and
  # the file so no audio or text stays with the provider.
  # https://soniox.com/docs/stt/async/async-transcription
  class Soniox < Base
    API = "https://api.soniox.com/v1".freeze
    LIVE_URL = "wss://stt-rt.soniox.com/transcribe-websocket".freeze
    LIVE_MODEL = "stt-rt-v6".freeze
    # Longest single recording a live key may stream.
    LIVE_MAX_SECONDS = 4 * 3600

    # A single-use key valid for 60 seconds to open one stream of at most
    # LIVE_MAX_SECONDS. https://soniox.com/docs/stt/guides/direct-stream
    def live_session(reference: nil)
      body = { usage_type: "transcribe_websocket", expires_in_seconds: 60, single_use: true,
               max_session_duration_seconds: LIVE_MAX_SECONDS }
      body[:client_reference_id] = reference.to_s[0, 256] if reference.present?
      created = request_json(:post, "#{API}/auth/temporary-api-key", headers: auth, json: body, expect: [200, 201])
      key = created&.dig("api_key") or raise Error, "The speech-to-text provider did not issue a live key."
      {
        url: LIVE_URL, api_key: key, model: live_model,
        config: { model: live_model, audio_format: "auto", enable_speaker_diarization: true }
      }
    end

    def live_model
      model.start_with?("stt-rt-") ? model : LIVE_MODEL
    end

    private

    def perform(bytes, filename:, language:)
      file_id = nil
      transcription_id = nil
      begin
        upload = request_json(:post, "#{API}/files", headers: auth,
                                                     form: [["file", *multipart_file(bytes, filename)]])
        file_id = upload&.dig("id") or raise Error, "The provider did not accept the audio file."

        config = { model: model, file_id: file_id, enable_speaker_diarization: true }
        config[:language_hints] = [language.split("-").first] if language
        created = request_json(:post, "#{API}/transcriptions", headers: auth, json: config)
        transcription_id = created&.dig("id") or raise Error, "The provider did not start the transcription."

        status = poll_until("transcription") do
          current = request_json(:get, "#{API}/transcriptions/#{transcription_id}", headers: auth, expect: [200])
          case current&.dig("status")
          when "completed" then current
          when "error" then raise Error, "The speech-to-text provider could not transcribe this audio."
          end
        end

        transcript = request_json(:get, "#{API}/transcriptions/#{transcription_id}/transcript",
                                  headers: auth, expect: [200])
        duration_ms = status["audio_duration_ms"]
        [render_tokens(Array(transcript&.dig("tokens"))), (duration_ms / 1000.0 if duration_ms.is_a?(Numeric))]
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
          segments << [token["speaker"], +token["text"]]
        end
      end
      format_speakers(segments)
    end

    def cleanup(kind, id)
      return unless id

      request_json(:delete, "#{API}/#{kind}/#{id}", headers: auth, expect: [200, 202, 204, 404])
    rescue ProviderError => e
      Rails.logger.warn("OpenScribe could not delete Soniox #{kind.singularize}: #{e.message}")
    end
  end
end
