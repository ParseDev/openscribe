require "json"
require "net/http"
require "uri"

# Minimal, dependency-free multi-provider LLM gateway.
#
# Wire formats:
#   openai / openai_compatible  -> OpenAI chat/completions (+ audio/transcriptions)
#   anthropic                   -> /messages with SSE content_block_delta
#   ollama                      -> /api/chat with NDJSON
#
class LlmGateway
  class Error < StandardError; end

  PROVIDERS = %w[openai anthropic openai_compatible ollama].freeze

  attr_reader :provider, :model, :base_url

  def self.from_settings
    keys = %w[llm.provider llm.model llm.api_key llm.base_url]
    stored = Setting.where(key: keys).pluck(:key, :value).to_h
    provider = stored["llm.provider"] || Setting::DEFAULTS.fetch("llm.provider")
    model = stored["llm.model"].presence || LlmCatalog.default_model(provider)
    new(
      provider: provider,
      model: model,
      api_key: stored["llm.api_key"],
      base_url: (stored["llm.base_url"] if provider == "openai_compatible")
    )
  end

  def self.validate_base_url!(base_url)
    uri = URI.parse(base_url)
    return if uri.is_a?(URI::HTTP) && uri.host.present? && !uri.userinfo && !uri.query && !uri.fragment

    raise Error, "Enter an HTTP or HTTPS base URL without credentials, query parameters, or a fragment."
  rescue URI::InvalidURIError
    raise Error, "Enter a valid HTTP or HTTPS base URL."
  end

  def initialize(provider:, model:, api_key: nil, base_url: nil)
    @provider = provider.to_s
    @model = model.to_s.strip
    @api_key = api_key.to_s.strip
    @base_url = base_url.to_s.strip.presence
    validate!
  end

  def validate!
    raise Error, "Unknown provider." unless PROVIDERS.include?(provider)
    if requires_key? && api_key.empty?
      raise Error, "An API key is required for #{provider}. Add it in Settings."
    end
    raise Error, "Enter an API key without control characters." if api_key.match?(/[[:cntrl:]]/)
    raise Error, "No model configured. Pick one in Settings." if model.empty?
    unless LlmCatalog.valid_model?(provider, model)
      raise Error, "Choose a model from the provider catalog in Settings."
    end
    if provider == "openai_compatible" && base_url.nil?
      raise Error, "openai_compatible needs a base URL (e.g. https://api.groq.com/openai/v1)."
    end
    self.class.validate_base_url!(base_url) if base_url && %w[openai_compatible ollama].include?(provider)
  end

  def requires_key?
    %w[openai anthropic openai_compatible].include?(provider)
  end

  # Stream a chat completion, yielding each text delta as it arrives.
  # Returns the full text.
  def stream_chat(system:, user:, temperature: 0.2, max_tokens: 4000)
    uri, headers, body = chat_request(system, user, temperature, max_tokens)
    full = +""
    start_http(uri) do |http|
      request = Net::HTTP::Post.new(uri.request_uri, headers)
      request.body = JSON.dump(body)
      http.request(request) do |response|
        validate_response!(response)
        buffer = +""
        response.read_body do |chunk|
          buffer << chunk
          while (idx = buffer.index("\n"))
            line = buffer.slice!(0, idx + 1)
            emit(line, full) { |d| yield d if block_given? }
          end
        end
        emit(buffer, full) { |d| yield d if block_given? } unless buffer.strip.empty?
      end
    end
    raise Error, "The provider returned no note text." if full.blank?
    full
  end

  def test_connection
    stream_chat(system: "Reply with exactly the single word: OK", user: "ping",
                temperature: 0.0, max_tokens: 8)
    true
  end

  # OpenAI wire format /audio/transcriptions (works with OpenAI, Groq, and any
  # compatible proxy that implements whisper-style endpoints).
  def transcribe(path, filename: "audio.webm")
    unless %w[openai openai_compatible].include?(provider)
      raise Error, "Transcription needs the openai or openai_compatible provider " \
                   "(Anthropic and Ollama do not offer audio endpoints here)."
    end
    model = Setting.get("llm.transcription_model")
    uri = uri_for("audio/transcriptions")
    body = {
      "file" => [File.read(path, mode: "rb"),
                 { filename: filename, content_type: "application/octet-stream" }],
      "model" => model
    }
    start_http(uri) do |http|
      request = Net::HTTP::Post.new(uri.request_uri)
      request["authorization"] = "Bearer #{api_key}"
      request.set_form(multipart_fields(body), "multipart/form-data")
      response = http.request(request)
      validate_response!(response)
      result = json_parse(response.body)
      raise Error, "The provider returned an invalid transcription." unless result.is_a?(Hash) && result["text"].is_a?(String)
      result["text"]
    end
  end

  private

  attr_reader :api_key

  # Providers can echo credentials or visit data in their error bodies.
  def validate_response!(response)
    code = response.code.to_i
    return if code == 200

    detail = case code
    when 401, 403 then " Check the API key and model access in Settings."
    when 429 then " Check the provider's rate limit or quota."
    else " Check the provider settings and try again."
    end
    raise Error, "The provider returned HTTP #{code}.#{detail}"
  end

  def emit(line, full)
    delta = parse_stream_line(line)
    return if delta.nil? || delta.empty?
    full << delta
    yield delta
  end

  def multipart_fields(body)
    body.map do |name, value|
      if value.is_a?(Array)
        [name, value[0], value[1]]
      else
        [name, value]
      end
    end
  end

  def start_http(uri)
    http = Net::HTTP.new(uri.hostname, uri.port, nil)
    http.use_ssl = uri.scheme == "https"
    http.open_timeout = 15
    http.read_timeout = 300
    http.start { |h| yield h }
  rescue SocketError, Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout,
         SystemCallError, EOFError, OpenSSL::SSL::SSLError, Net::HTTPBadResponse
    raise Error, "Could not reach #{uri.host}:#{uri.port}."
  end

  def uri_for(path)
    URI.join(endpoint_root, path)
  end

  def endpoint_root
    case provider
    when "openai" then "https://api.openai.com/v1/"
    when "anthropic" then "https://api.anthropic.com/v1/"
    when "ollama" then ensure_slash(base_url || "http://localhost:11434")
    else ensure_slash(base_url)
    end
  end

  def ensure_slash(url)
    url.end_with?("/") ? url : "#{url}/"
  end

  def chat_request(system, user, temperature, max_tokens)
    messages = [{ role: "user", content: user }]
    case provider
    when "anthropic"
      headers = {
        "content-type" => "application/json",
        "x-api-key" => api_key,
        "anthropic-version" => "2023-06-01"
      }
      body = { model: model, max_tokens: max_tokens, system: system,
               messages: messages, stream: true, temperature: temperature }
      [uri_for("messages"), headers, body]
    when "ollama"
      headers = { "content-type" => "application/json" }
      body = { model: model, stream: true,
               options: { temperature: temperature, num_predict: max_tokens },
               messages: [{ role: "system", content: system }] + messages }
      [uri_for("api/chat"), headers, body]
    else # openai, openai_compatible
      headers = { "content-type" => "application/json",
                  "authorization" => "Bearer #{api_key}" }
      body = { model: model, stream: true, max_tokens: max_tokens,
               temperature: temperature,
               messages: [{ role: "system", content: system }] + messages }
      [uri_for("chat/completions"), headers, body]
    end
  end

  def parse_stream_line(line)
    line = line.to_s.strip
    return nil if line.empty?

    if provider == "ollama"
      data = json_parse(line)
      raise Error, "The provider reported an error while streaming." if data&.key?("error")
      data&.dig("message", "content")
    else
      return nil unless line.start_with?("data:")
      payload = line.sub(/\Adata:\s*/, "")
      return nil if payload == "[DONE]"
      data = json_parse(payload)
      return nil unless data
      if data.key?("error") || data["type"] == "error"
        raise Error, "The provider reported an error while streaming."
      end
      if provider == "anthropic"
        data["delta"]["text"] if data["type"] == "content_block_delta"
      else
        data.dig("choices", 0, "delta", "content")
      end
    end
  end

  def json_parse(text)
    result = JSON.parse(text)
    result if result.is_a?(Hash)
  rescue JSON::ParserError
    nil
  end
end
