module Transcription
  # OpenAI's /audio/transcriptions and any compatible server (Groq, a local
  # whisper.cpp or faster-whisper server, LocalAI...).
  #
  # whisper-1 and most compatible servers return verbose_json with the audio
  # duration. gpt-4o-transcribe models only return json, and
  # gpt-4o-transcribe-diarize returns diarized segments.
  class OpenaiWhisper < Base
    private

    def perform(bytes, filename:, language:)
      form = [["file", *multipart_file(bytes, filename)], ["model", model]]
      form << ["language", language.split("-").first] if language
      format = response_format
      form << ["response_format", format]
      form << ["chunking_strategy", "auto"] if format == "diarized_json"

      headers = api_key.present? ? { "authorization" => "Bearer #{api_key}" } : {}
      data = request_json(:post, "#{root}/audio/transcriptions", headers: headers, form: form, expect: [200])
      raise Error, "The provider returned an invalid transcription." unless data && data["text"].is_a?(String)

      [text_from(data), duration_from(data)]
    end

    def root
      (base_url || Transcription.spec("openai")["default_base_url"]).chomp("/")
    end

    def response_format
      return "diarized_json" if model.include?("diarize")
      return "json" if model.start_with?("gpt-")

      "verbose_json"
    end

    def text_from(data)
      segments = Array(data["segments"])
      if segments.any? { |segment| segment.is_a?(Hash) && segment["speaker"].present? }
        format_speakers(segments.map { |segment| [segment["speaker"], segment["text"]] })
      else
        data["text"]
      end
    end

    def duration_from(data)
      return data["duration"].to_f if data["duration"].is_a?(Numeric)

      usage = data["usage"]
      return usage["seconds"].to_f if usage.is_a?(Hash) && usage["seconds"].is_a?(Numeric)

      ends = Array(data["segments"]).filter_map { |segment| segment["end"] if segment.is_a?(Hash) }
      ends.select { |value| value.is_a?(Numeric) }.max&.to_f
    end
  end
end
