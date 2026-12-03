# Streams chat completions through RubyLLM for one account's provider, model
# and key.
#
# Keys are never set on the global RubyLLM configuration: each call builds an
# isolated RubyLLM.context carrying only this account's key and endpoint, so
# concurrent requests from different users never share credentials.
#
# After every completion the gateway publishes a generic usage notification
# that a deployment can subscribe to for metering:
#
#   ActiveSupport::Notifications.subscribe("openscribe.llm_usage") do |event|
#     event.payload # => { user_id:, provider:, model:, input_tokens:, output_tokens:, operation: }
#   end
#
# Anything set in #usage_metadata (for example { visit_id: 12 }) is added to
# the payload.
class LlmGateway
  class Error < ProviderError; end

  OLLAMA_HOSTED_ERROR = "Ollama is only available when you self-host OpenScribe."
  USAGE_EVENT = "openscribe.llm_usage"

  attr_reader :provider, :model, :base_url, :user_id
  attr_writer :usage_metadata

  def usage_metadata
    @usage_metadata ||= {}
  end

  def self.from_settings(user, resolver: ProviderResolver.current)
    config = resolver.llm_config(user)
    resolver.permit_llm!(user, provider: config.provider, model: config.model)
    new(**config.to_h, user_id: user&.id)
  rescue ProviderError => e
    raise e.is_a?(Error) ? e : Error.new(e.message)
  end

  # Local providers are refused on hosted instances unless an administrator
  # pinned them (managed: true).
  def self.provider_available?(provider, managed: false)
    managed || !(LlmCatalog.local?(provider) && Deployment.hosted?)
  end

  def self.ensure_provider_available!(provider, managed: false)
    raise Error, OLLAMA_HOSTED_ERROR unless provider_available?(provider, managed: managed)
  end

  def initialize(provider:, model:, api_key: nil, base_url: nil, trusted_base_url: false, user_id: nil)
    @provider = provider.to_s
    @model = model.to_s.strip
    @api_key = api_key.to_s.strip
    @base_url = base_url.to_s.strip.presence
    @trusted = trusted_base_url
    @user_id = user_id
    validate!
  end

  # Stream a completion, yielding each text delta as it arrives. Returns the
  # full text.
  def stream_chat(system:, user:, temperature: 0.2, max_tokens: 8000, operation: "generate")
    full = +""
    response = NetworkGuard.with_pin(endpoint, @pinned_addresses) do
      chat = build_chat(system: system, temperature: temperature, max_tokens: max_tokens)
      chat.ask(user) do |chunk|
        delta = chunk_text(chunk)
        next if delta.empty?

        full << delta
        yield delta if block_given?
      end
    end
    publish_usage(response, operation)
    raise Error, "The provider returned no note text." if full.blank?

    full
  rescue RubyLLM::Error, Faraday::Error => e
    raise Error, error_message(e)
  rescue RubyLLM::ConfigurationError, RubyLLM::ModelNotFoundError, ArgumentError
    raise Error, "Check the provider, model and base URL in Settings."
  end

  def test_connection
    stream_chat(system: "Reply with exactly the single word: OK", user: "ping",
                temperature: 0.0, max_tokens: 512, operation: "test")
    true
  end

  private

  attr_reader :api_key

  def spec
    LlmCatalog.spec(provider)
  end

  def validate!
    raise Error, "Unknown provider." unless spec
    self.class.ensure_provider_available!(provider, managed: @trusted)
    if LlmCatalog.needs_key?(provider) && api_key.empty?
      raise Error, "An API key is required for #{spec['label']}. Add it in Settings."
    end
    raise Error, "Enter an API key without control characters." if api_key.match?(/[[:cntrl:]]/)
    raise Error, "No model configured. Pick one in Settings." if model.empty?
    raise Error, "Enter a valid model ID." unless LlmCatalog.valid_model?(provider, model)
    if LlmCatalog.needs_base_url?(provider) && base_url.nil?
      raise Error, "This provider needs a base URL (e.g. https://api.groq.com/openai/v1)."
    end
    @base_url = nil unless LlmCatalog.accepts_base_url?(provider)
    @base_url = normalize_ollama_url(@base_url) if @base_url && provider == "ollama"
    # Admin-managed endpoints are trusted; anything an account typed in goes
    # through the SSRF guard and is pinned for the call.
    @pinned_addresses = base_url ? NetworkGuard.validate_base_url!(base_url, trusted: @trusted) : []
  rescue ProviderError => e
    raise e.is_a?(Error) ? e : Error.new(e.message)
  end

  # Ollama serves its OpenAI-style API under /v1; accept the bare root too.
  def normalize_ollama_url(url)
    uri = URI.parse(url)
    uri.path.blank? || uri.path == "/" ? "#{url.chomp('/')}/v1" : url
  end

  def endpoint
    base_url || spec["default_base_url"]
  end

  def build_chat(system:, temperature:, max_tokens:)
    key_option = spec["key_option"]
    base_option = spec["base_option"]
    url = endpoint
    key = api_key.presence
    extra = spec.fetch("config", {})
    context = RubyLLM.context do |config|
      extra.each { |option, value| config.public_send("#{option}=", value) }
      config.public_send("#{key_option}=", key) if key_option && key
      config.public_send("#{base_option}=", url) if base_option && url
    end
    chat = context.chat(model: model, provider: spec["ruby_llm"], protocol: spec["protocol"],
                        assume_model_exists: true)
    chat.with_instructions(system)
    chat.with_max_output_tokens(max_tokens) if max_tokens
    # Reasoning models reject a sampling temperature.
    chat.with_temperature(temperature) unless reasoning_model?(chat)
    chat
  end

  def reasoning_model?(chat)
    Array(chat.model&.capabilities).map(&:to_s).include?("reasoning")
  rescue StandardError
    false
  end

  def chunk_text(chunk)
    content = chunk.content
    content = content.text if content.respond_to?(:text)
    content.is_a?(String) ? content : ""
  end

  def publish_usage(response, operation)
    tokens = response.respond_to?(:tokens) ? response.tokens : nil
    ActiveSupport::Notifications.instrument(
      USAGE_EVENT,
      **usage_metadata.to_h.symbolize_keys,
      user_id: user_id,
      provider: provider,
      model: model,
      model_id: (response.model if response.respond_to?(:model)).presence || model,
      input_tokens: (tokens.input if tokens.respond_to?(:input)),
      output_tokens: (tokens.output if tokens.respond_to?(:output)),
      operation: operation
    )
  rescue StandardError => e
    Rails.logger.warn("OpenScribe usage notification failed: #{e.class}")
  end

  # Providers can echo credentials or visit data in their error bodies, so
  # only the status code reaches the user.
  def error_message(error)
    status = error.respond_to?(:response) ? error.response&.status.to_i : 0
    status = error.response[:status].to_i if status.zero? && error.response.is_a?(Hash)
    if status.zero?
      return "Could not reach #{endpoint_host}." if error.is_a?(RubyLLM::ConnectionError) || error.is_a?(Faraday::ConnectionFailed) || error.is_a?(Faraday::TimeoutError)

      return "The provider reported an error while streaming."
    end

    detail = case status
    when 401, 403 then " Check the API key and model access in Settings."
    when 404 then " Check the model ID and base URL in Settings."
    when 429 then " Check the provider's rate limit or quota."
    else " Check the provider settings and try again."
    end
    "The provider returned HTTP #{status}.#{detail}"
  end

  def endpoint_host
    url = endpoint
    return spec["label"] unless url

    uri = URI.parse(url)
    "#{uri.host}:#{uri.port}"
  rescue URI::InvalidURIError
    spec["label"]
  end
end
