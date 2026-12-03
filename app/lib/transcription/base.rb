require "json"
require "open3"
require "securerandom"

module Transcription
  # Shared plumbing for the adapters: input handling, SSRF pinning, HTTP with
  # sanitized errors, speaker formatting and the usage notification.
  # Subclasses implement #perform(bytes, filename:, language:) and return
  # [text, duration_seconds_or_nil].
  class Base
    CONTENT_TYPES = {
      "webm" => "audio/webm", "ogg" => "audio/ogg", "oga" => "audio/ogg", "wav" => "audio/wav",
      "mp3" => "audio/mpeg", "m4a" => "audio/mp4", "mp4" => "audio/mp4", "flac" => "audio/flac",
      "aac" => "audio/aac"
    }.freeze

    attr_reader :provider, :model, :base_url, :user_id
    # Extra fields for the usage notification, for example { visit_id: 12 }.
    attr_writer :usage_metadata

    def usage_metadata
      @usage_metadata ||= {}
    end

    def initialize(provider:, model:, api_key: nil, base_url: nil, trusted_base_url: false, user_id: nil,
                   poll_interval: 1.0, poll_timeout: 600)
      @provider = provider
      @model = model.to_s.strip
      @api_key = api_key.to_s.strip
      @base_url = base_url.to_s.strip.presence
      @trusted = trusted_base_url
      @user_id = user_id
      @poll_interval = poll_interval
      @poll_timeout = poll_timeout
      validate!
    end

    def transcribe(io_or_path, filename: "audio.webm", language: nil)
      language = language.to_s.strip.presence
      raise Error, "Enter a language code such as en or fr-CA." if language && !language.match?(LANGUAGE)

      bytes = read_audio(io_or_path)
      raise Error, "The audio file is empty." if bytes.empty?

      text, duration = NetworkGuard.with_pin(base_url, @pinned_addresses) do
        perform(bytes, filename: filename.presence || "audio.webm", language: language)
      end
      duration ||= probe_duration(io_or_path)
      raise Error, "The provider returned an invalid transcription." unless text.is_a?(String)

      result = Result.new(text: text.strip, duration_seconds: duration&.to_f&.round(3), provider: provider, model: model)
      publish_usage(result)
      result
    end

    # Whether this adapter, with its current model and endpoint, can stream
    # live from the browser. Overridden by the streaming adapters.
    def streaming?
      false
    end

    # Mints a short-lived credential for the browser. Returns
    # { provider:, model:, ws_url:, protocols:, config:, expires_at:,
    #   sample_rate:, keepalive_ms: }. Never returns the account's key.
    def streaming_session(language: nil)
      raise Error, "This speech-to-text provider does not stream live."
    end

    private

    attr_reader :api_key

    def streaming_language(language)
      language = language.to_s.strip.presence
      raise Error, "Enter a language code such as en or fr-CA." if language && !language.match?(LANGUAGE)

      language
    end

    # The provider's expiry when it parses, else now + fallback seconds.
    def expiry_from(value, fallback_seconds)
      parsed = Time.zone.parse(value) if value.is_a?(String)
      parsed || fallback_seconds.seconds.from_now
    rescue ArgumentError
      fallback_seconds.seconds.from_now
    end

    def validate!
      if Transcription.needs_key?(provider) && api_key.empty?
        raise Error, "Add a speech-to-text API key in Settings."
      end
      raise Error, "Enter an API key without control characters." if api_key.match?(/[[:cntrl:]]/)
      raise Error, "Enter a valid speech-to-text model ID." unless Transcription.valid_model?(provider, model)
      if Transcription.needs_base_url?(provider) && base_url.nil?
        raise Error, "This speech-to-text provider needs a base URL."
      end
      @base_url = nil unless Transcription.accepts_base_url?(provider)
      @pinned_addresses = base_url ? NetworkGuard.validate_base_url!(base_url, trusted: @trusted) : []
    rescue ProviderError => e
      raise e.is_a?(Error) ? e : Error.new(e.message)
    end

    def read_audio(io_or_path)
      if io_or_path.respond_to?(:read)
        io_or_path.rewind if io_or_path.respond_to?(:rewind)
        io_or_path.read.to_s.b
      else
        File.binread(io_or_path.to_s)
      end
    end

    def content_type_for(filename)
      CONTENT_TYPES.fetch(File.extname(filename.to_s).delete_prefix(".").downcase, "application/octet-stream")
    end

    # Measure the audio locally when the provider does not report a length.
    def probe_duration(io_or_path)
      return nil if io_or_path.respond_to?(:read)

      out, status = Open3.capture2("ffprobe", "-v", "error", "-show_entries", "format=duration",
                                   "-of", "default=noprint_wrappers=1:nokey=1", io_or_path.to_s)
      Float(out.strip) if status.success?
    rescue SystemCallError, ArgumentError, TypeError
      nil
    end

    def publish_usage(result)
      ActiveSupport::Notifications.instrument(
        USAGE_EVENT,
        **usage_metadata.to_h.symbolize_keys,
        user_id: user_id, provider: provider, model: model, duration_seconds: result.duration_seconds
      )
    rescue StandardError => e
      Rails.logger.warn("OpenScribe usage notification failed: #{e.class}")
    end

    # Sends a request and returns the parsed JSON object (or nil for an empty
    # body). Upstream bodies never reach the error message.
    def request_json(method, url, headers: {}, json: nil, body: nil, form: nil, expect: [ 200, 201, 204 ])
      uri = URI.parse(url)
      NetworkGuard.http_start(uri) do |http|
        request = Net::HTTP.const_get(method.to_s.capitalize).new(uri.request_uri)
        headers.each { |name, value| request[name] = value }
        if json
          request["content-type"] = "application/json"
          request.body = JSON.generate(json)
        elsif form
          boundary = "openscribe-#{SecureRandom.hex(16)}"
          request["content-type"] = "multipart/form-data; boundary=#{boundary}"
          request.body = multipart_body(form, boundary)
        elsif body
          request.body = body
        end
        response = http.request(request)
        check_response!(response, expect)
        parse_json(response.body)
      end
    rescue ProviderError => e
      raise e.is_a?(Error) ? e : Error.new(e.message)
    end

    def check_response!(response, expect)
      code = response.code.to_i
      return if expect.include?(code)

      detail = case code
      when 401, 403 then " Check the speech-to-text API key in Settings."
      when 404 then " Check the speech-to-text model and base URL in Settings."
      when 413 then " The audio chunk is too large for this provider."
      when 429 then " Check the provider's rate limit or quota."
      else " Check the speech-to-text settings and try again."
      end
      raise Error, "The speech-to-text provider returned HTTP #{code}.#{detail}"
    end

    def parse_json(text)
      return nil if text.blank?

      result = JSON.parse(text)
      result.is_a?(Hash) ? result : raise(Error, "The provider returned an invalid transcription.")
    rescue JSON::ParserError
      raise Error, "The provider returned an invalid transcription."
    end

    def multipart_file(bytes, filename)
      [ bytes, { filename: filename, content_type: content_type_for(filename) } ]
    end

    # form: [[name, value], [name, bytes, { filename:, content_type: }], ...]
    def multipart_body(form, boundary)
      body = +"".b
      form.each do |name, value, options|
        body << "--#{boundary}\r\n".b
        if options
          filename = options[:filename].to_s.gsub(/["\r\n\\]/, "_")
          body << %(Content-Disposition: form-data; name="#{name}"; filename="#{filename}"\r\n).b
          body << "Content-Type: #{options[:content_type]}\r\n\r\n".b
        else
          body << %(Content-Disposition: form-data; name="#{name}"\r\n\r\n).b
        end
        body << value.to_s.b << "\r\n".b
      end
      body << "--#{boundary}--\r\n".b
    end

    def poll_until(description)
      deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + @poll_timeout
      loop do
        result = yield
        return result if result

        if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
          raise Error, "The #{description} did not finish in time. Try a shorter recording."
        end
        sleep(@poll_interval) if @poll_interval.to_f.positive?
      end
    end

    # segments: [[speaker, text], ...] in order. Labels speakers "Speaker 1",
    # "Speaker 2"... in order of first appearance and merges consecutive
    # turns. With fewer than two speakers the plain text is returned.
    def format_speakers(segments)
      segments = segments.map { |speaker, text| [ speaker, text.to_s.strip ] }.reject { |_, text| text.empty? }
      speakers = segments.map(&:first).compact.uniq
      return segments.map(&:last).join(" ").squeeze(" ") if speakers.size < 2

      numbers = speakers.each_with_index.to_h { |speaker, index| [ speaker, index + 1 ] }
      turns = []
      segments.each do |speaker, text|
        if turns.any? && turns.last[0] == speaker
          turns.last[1] << " " << text
        else
          turns << [ speaker, +text ]
        end
      end
      turns.map { |speaker, text| "Speaker #{numbers.fetch(speaker, '?')}: #{text}" }.join("\n")
    end
  end
end
