require "ipaddr"
require "json"
require "net/http"
require "resolv"
require "socket"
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

  OLLAMA_HOSTED_ERROR = "Ollama is only available when you self-host OpenScribe."

  # Addresses a hosted instance must never connect to on a user's behalf.
  BLOCKED_NETWORKS = %w[
    0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12
    192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4 255.255.255.255/32
    ::/96 ::ffff:0:0/96 64:ff9b::/96 fc00::/7 fe80::/10 fec0::/10 ff00::/8
  ].map { |range| IPAddr.new(range) }.freeze

  attr_reader :provider, :model, :base_url, :transcription_model

  def self.from_settings(user)
    stored = Setting.values_for(user)
    provider = stored["llm.provider"]
    model = stored["llm.model"].presence || LlmCatalog.default_model(provider)
    new(
      provider: provider,
      model: model,
      api_key: stored["llm.api_key"],
      base_url: (stored["llm.base_url"] if provider == "openai_compatible"),
      transcription_model: stored["llm.transcription_model"]
    )
  end

  def self.provider_available?(provider)
    !(provider == "ollama" && Deployment.hosted?)
  end

  def self.ensure_provider_available!(provider)
    raise Error, OLLAMA_HOSTED_ERROR unless provider_available?(provider)
  end

  # Syntax only: scheme, host, no credentials, query or fragment.
  def self.validate_base_url_format!(base_url)
    uri = URI.parse(base_url)
    return uri if uri.is_a?(URI::HTTP) && uri.host.present? && !uri.userinfo && !uri.query && !uri.fragment

    raise Error, "Enter an HTTP or HTTPS base URL without credentials, query parameters, or a fragment."
  rescue URI::InvalidURIError
    raise Error, "Enter a valid HTTP or HTTPS base URL."
  end

  # Syntax check, plus (on hosted instances) an SSRF guard: every address the
  # host resolves to must be public. Returns the vetted addresses (empty when
  # self-hosted) so the caller can pin the connection to one of them.
  def self.validate_base_url!(base_url)
    uri = validate_base_url_format!(base_url)
    return [] unless Deployment.hosted?

    public_addresses_for!(uri.hostname)
  end

  def self.public_addresses_for!(host)
    addresses = resolve_host(host)
    raise Error, "Could not resolve #{host}." if addresses.empty?
    if addresses.any? { |address| blocked_address?(address) }
      raise Error, "That base URL points to a private or local network address. " \
                   "Use a public HTTPS endpoint, or self-host OpenScribe to reach local models."
    end
    addresses
  end

  def self.resolve_host(host)
    host = host.to_s.delete_prefix("[").delete_suffix("]")
    return [IPAddr.new(host).to_s] if ip_literal?(host)

    Addrinfo.getaddrinfo(host, nil, nil, :STREAM).map(&:ip_address).uniq
  rescue SocketError, IPAddr::InvalidAddressError
    []
  end

  def self.ip_literal?(host)
    IPAddr.new(host)
    true
  rescue IPAddr::InvalidAddressError
    false
  end

  def self.blocked_address?(address)
    ip = IPAddr.new(address.to_s.sub(/%.*\z/, ""))
    ip = ip.native if ip.ipv6? && ip.ipv4_mapped?
    BLOCKED_NETWORKS.any? { |range| range.family == ip.family && range.include?(ip) }
  rescue IPAddr::InvalidAddressError
    true
  end

  def initialize(provider:, model:, api_key: nil, base_url: nil, transcription_model: nil)
    @provider = provider.to_s
    @model = model.to_s.strip
    @api_key = api_key.to_s.strip
    @base_url = base_url.to_s.strip.presence
    @transcription_model = transcription_model.to_s.strip.presence || Setting::DEFAULTS.fetch("llm.transcription_model")
    validate!
  end

  def validate!
    raise Error, "Unknown provider." unless PROVIDERS.include?(provider)
    self.class.ensure_provider_available!(provider)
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
    if base_url && %w[openai_compatible ollama].include?(provider)
      @pinned_addresses = self.class.validate_base_url!(base_url)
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
    uri = uri_for("audio/transcriptions")
    body = {
      "file" => [File.read(path, mode: "rb"),
                 { filename: filename, content_type: "application/octet-stream" }],
      "model" => transcription_model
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

  # Net::HTTP never follows redirects on its own, and validate_response!
  # treats any non-200 (including 3xx) as an error, so a vetted host cannot
  # bounce a request to a private address.
  def start_http(uri)
    http = Net::HTTP.new(uri.hostname, uri.port, nil)
    # On hosted instances, connect to the address that passed the SSRF check
    # (TLS SNI and the Host header still use the hostname), which closes the
    # DNS-rebinding window between validation and connection.
    http.ipaddr = @pinned_addresses.first if @pinned_addresses.present? && base_url_host?(uri)
    http.use_ssl = uri.scheme == "https"
    http.open_timeout = 15
    http.read_timeout = 300
    http.start { |h| yield h }
  rescue SocketError, Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout,
         SystemCallError, EOFError, OpenSSL::SSL::SSLError, Net::HTTPBadResponse
    raise Error, "Could not reach #{uri.host}:#{uri.port}."
  end

  def base_url_host?(uri)
    base_url && URI.parse(base_url).hostname == uri.hostname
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
