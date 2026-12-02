module Transcription
  # Deepgram pre-recorded REST API: the audio goes in the request body and the
  # transcript comes back in the same response.
  # https://developers.deepgram.com/docs/pre-recorded-audio
  class Deepgram < Base
    ENDPOINT = "https://api.deepgram.com/v1/listen".freeze

    private

    def perform(bytes, filename:, language:)
      params = { model: model, smart_format: true, diarize: true, punctuate: true }
      params[:language] = language if language
      data = request_json(
        :post, "#{ENDPOINT}?#{URI.encode_www_form(params)}",
        headers: { "authorization" => "Token #{api_key}", "content-type" => content_type_for(filename) },
        body: bytes, expect: [200]
      )
      alternative = data&.dig("results", "channels", 0, "alternatives", 0)
      raise Error, "The provider returned an invalid transcription." unless alternative.is_a?(Hash)

      duration = data.dig("metadata", "duration")
      [text_from(alternative), (duration.to_f if duration.is_a?(Numeric))]
    end

    def text_from(alternative)
      words = Array(alternative["words"]).select { |word| word.is_a?(Hash) }
      if words.any? { |word| word.key?("speaker") }
        format_speakers(words.map { |word| [word["speaker"], word["punctuated_word"] || word["word"]] })
      else
        alternative["transcript"].to_s
      end
    end
  end
end
