module Transcription
  # Deepgram pre-recorded REST API: the audio goes in the request body and the
  # transcript comes back in the same response.
  # https://developers.deepgram.com/docs/pre-recorded-audio
  class Deepgram < Base
    ENDPOINT = "https://api.deepgram.com/v1/listen".freeze
    API = "https://api.deepgram.com/v1".freeze
    WEBSOCKET = "wss://api.deepgram.com/v1/listen".freeze

    def streaming?
      base_url.nil? && Transcription.streaming_model?(provider, model)
    end

    # https://developers.deepgram.com/reference/token-based-auth-api/grant-token
    # https://developers.deepgram.com/docs/live-streaming-audio
    def streaming_session(language: nil)
      raise Error, "This Deepgram model does not stream live." unless streaming?

      language = streaming_language(language)
      api = Streaming.http_base(API, "/deepgram/v1")
      granted = request_json(:post, "#{api}/auth/grant", headers: { "authorization" => "Token #{api_key}" },
                                                          json: { ttl_seconds: Streaming::TOKEN_TTL }, expect: [ 200, 201 ])
      token = granted&.dig("access_token")
      unless token.is_a?(String) && token.match?(/\A[\w.-]{8,4096}\z/)
        raise Error, "The provider did not return a streaming token."
      end

      params = {
        model: model, encoding: "linear16", sample_rate: Streaming::SAMPLE_RATE, channels: 1,
        diarize: true, smart_format: true, punctuate: true, interim_results: true,
        endpointing: 300, utterance_end_ms: 1000
      }
      params[:language] = language if language
      ttl = granted["expires_in"].is_a?(Numeric) ? granted["expires_in"].to_i : Streaming::TOKEN_TTL
      {
        provider: provider, model: model,
        ws_url: "#{Streaming.ws_base(WEBSOCKET, '/deepgram/v1/listen')}?#{URI.encode_www_form(params)}",
        protocols: [ "bearer", token ], config: nil,
        expires_at: ttl.seconds.from_now.iso8601,
        sample_rate: Streaming::SAMPLE_RATE, keepalive_ms: Streaming::KEEPALIVE_MS
      }
    end

    private

    def perform(bytes, filename:, language:)
      params = { model: model, smart_format: true, diarize: true, punctuate: true }
      params[:language] = language if language
      data = request_json(
        :post, "#{ENDPOINT}?#{URI.encode_www_form(params)}",
        headers: { "authorization" => "Token #{api_key}", "content-type" => content_type_for(filename) },
        body: bytes, expect: [ 200 ]
      )
      alternative = data&.dig("results", "channels", 0, "alternatives", 0)
      raise Error, "The provider returned an invalid transcription." unless alternative.is_a?(Hash)

      duration = data.dig("metadata", "duration")
      [ text_from(alternative), (duration.to_f if duration.is_a?(Numeric)) ]
    end

    def text_from(alternative)
      words = Array(alternative["words"]).select { |word| word.is_a?(Hash) }
      if words.any? { |word| word.key?("speaker") }
        format_speakers(words.map { |word| [ word["speaker"], word["punctuated_word"] || word["word"] ] })
      else
        alternative["transcript"].to_s
      end
    end
  end
end
