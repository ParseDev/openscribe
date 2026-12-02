module Transcription
  # AssemblyAI: upload the bytes, create a transcript with speaker labels,
  # poll until it completes, then delete the transcript.
  # https://www.assemblyai.com/docs
  class AssemblyAi < Base
    API = "https://api.assemblyai.com/v2".freeze

    private

    def perform(bytes, filename:, language:)
      transcript_id = nil
      begin
        upload = request_json(:post, "#{API}/upload",
                              headers: auth.merge("content-type" => "application/octet-stream"), body: bytes)
        audio_url = upload&.dig("upload_url") or raise Error, "The provider did not accept the audio file."

        config = { audio_url: audio_url, speech_models: [model], speaker_labels: true }
        config[:language_code] = language.tr("-", "_").downcase if language
        created = request_json(:post, "#{API}/transcript", headers: auth, json: config)
        transcript_id = created&.dig("id") or raise Error, "The provider did not start the transcription."

        done = poll_until("transcription") do
          current = request_json(:get, "#{API}/transcript/#{transcript_id}", headers: auth, expect: [200])
          case current&.dig("status")
          when "completed" then current
          when "error" then raise Error, "The speech-to-text provider could not transcribe this audio."
          end
        end

        utterances = Array(done["utterances"]).select { |utterance| utterance.is_a?(Hash) }
        text = utterances.any? ? format_speakers(utterances.map { |u| [u["speaker"], u["text"]] }) : done["text"].to_s
        duration = done["audio_duration"]
        [text, (duration.to_f if duration.is_a?(Numeric))]
      ensure
        cleanup(transcript_id)
      end
    end

    def auth
      { "authorization" => api_key }
    end

    def cleanup(id)
      return unless id

      request_json(:delete, "#{API}/transcript/#{id}", headers: auth, expect: [200, 204, 404])
    rescue ProviderError => e
      Rails.logger.warn("OpenScribe could not delete an AssemblyAI transcript: #{e.message}")
    end
  end
end
