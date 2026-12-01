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
# Deliberately no external gems: OpenScribe ships one lockfile and nothing else.
class LlmGateway
  class Error < StandardError; end

  PROVIDERS = %w[openai anthropic openai_compatible ollama].freeze

  attr_reader :provider, :model, :api_key, :base_url

  def self.from_settings
    provider = Setting.get("llm.provider")
    new(
      provider: provider,
      model: Setting.get("llm.model") || LlmCatalog.default_model(provider),
      api_key: Setting.get("llm.api_key"),
      base_url: Setting.get("llm.base_url")
    )
  end

  def initialize(provider:, model:, api_key: nil, base_url: nil)
    @provider = provider.to_s
    @model = model.to_s.strip
    @api_key = api_key.to_s.strip
    @base_url = base_url.to_s.strip.presence
    validate!
  end

  def validate!
    raise Error, "Unknown provider: #{provider}" unless PROVIDERS.include?(provider)
    raise Error, "No model configured. Pick one in Settings." if model.empty?
    if requires_key? && api_key.empty?
      raise Error, "An API key is required for #{provider}. Add it in Settings."
    end
    if provider == "openai_compatible" && base_url.nil?
      raise Error, "openai_compatible needs a base URL (e.g. https://api.groq.com/openai/v1)."
    end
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
        code = response.code.to_i
        unless code == 200
          detail = +""
          response.read_body { |c| detail << c.to_s; break if detail.size > 2000 }
          raise Error, "#{provider} returned HTTP #{code}: #{detail[0, 400]}"
        end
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
      unless response.code.to_i == 200
        raise Error, "transcription returned HTTP #{response.code}: #{response.body.to_s[0, 300]}"
      end
      JSON.parse(response.body).fetch("text", "").to_s
    end
  end

  private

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
    http = Net::HTTP.new(uri.host, uri.port)
    http.use_ssl = uri.scheme == "https"
    http.open_timeout = 15
    http.read_timeout = 300
    http.start { |h| yield h }
  rescue SocketError, Errno::ECONNREFUSED, Errno::EHOSTUNREACH, Net::OpenTimeout,
         Net::ReadTimeout, IOError, OpenSSL::SSL::SSLError => e
    raise Error, "Could not reach #{uri.host}:#{uri.port} (#{e.message})"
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
      data&.dig("message", "content")
    else
      return nil unless line.start_with?("data:")
      payload = line.sub(/\Adata:\s*/, "")
      return nil if payload == "[DONE]"
      data = json_parse(payload)
      return nil unless data
      if provider == "anthropic"
        data["delta"]["text"] if data["type"] == "content_block_delta"
      else
        data.dig("choices", 0, "delta", "content")
      end
    end
  end

  def json_parse(text)
    JSON.parse(text)
  rescue JSON::ParserError
    nil
  end
end
