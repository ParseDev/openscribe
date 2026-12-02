require "test_helper"

class LlmGatewayTest < ActiveSupport::TestCase
  OPENAI_RESPONSES = "https://api.openai.com/v1/responses".freeze

  setup do
    @openai = LlmGateway.new(provider: "openai", model: "gpt-4o-mini", api_key: "sk-test")
  end

  test "openai streams through RubyLLM and yields deltas in order" do
    stub_request(:post, OPENAI_RESPONSES)
      .with(headers: { "Authorization" => "Bearer sk-test" })
      .to_return(status: 200, body: openai_responses_stream("Hello", " world"),
                 headers: { "Content-Type" => "text/event-stream" })

    deltas = []
    text = @openai.stream_chat(system: "s", user: "u") { |d| deltas << d }
    assert_equal "Hello world", text
    assert_equal ["Hello", " world"], deltas
  end

  test "the system prompt, transcript, temperature and token cap reach the provider" do
    stub = stub_request(:post, OPENAI_RESPONSES).with { |request|
      body = JSON.parse(request.body)
      body["model"] == "gpt-4o-mini" && body["instructions"] == "Write a SOAP note." &&
        body["input"].to_s.include?("Patient has a cough") && body["temperature"] == 0.2 &&
        body["max_output_tokens"] == 8000 && body["stream"] == true
    }.to_return(status: 200, body: openai_responses_stream("ok"))

    @openai.stream_chat(system: "Write a SOAP note.", user: "Patient has a cough")
    assert_requested stub
  end

  test "reasoning models are sent without a temperature" do
    stub = stub_request(:post, OPENAI_RESPONSES).with { |request|
      !JSON.parse(request.body).key?("temperature")
    }.to_return(status: 200, body: openai_responses_stream("ok"))

    LlmGateway.new(provider: "openai", model: "o3-mini", api_key: "sk-test").stream_chat(system: "s", user: "u")
    assert_requested stub
  end

  test "anthropic streams text deltas with the user's key" do
    body = sse_body(
      { type: "message_start", message: { id: "m1", model: "claude-sonnet-4-5", usage: { input_tokens: 3, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Alpha" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " beta" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
      { type: "message_stop" }
    )
    stub_request(:post, "https://api.anthropic.com/v1/messages")
      .with(headers: { "x-api-key" => "sk-ant-test" })
      .to_return(status: 200, body: body, headers: { "Content-Type" => "text/event-stream" })

    gateway = LlmGateway.new(provider: "anthropic", model: "claude-sonnet-4-5", api_key: "sk-ant-test")
    assert_equal "Alpha beta", gateway.stream_chat(system: "s", user: "u")
  end

  test "openai_compatible uses the custom base url, chat completions and the system role" do
    stub = stub_request(:post, "https://api.groq.com/openai/v1/chat/completions").with { |request|
      JSON.parse(request.body)["messages"].first["role"] == "system"
    }.to_return(status: 200, body: sse_body({ choices: [{ delta: { content: "ok" } }] }, "[DONE]"))

    gateway = LlmGateway.new(provider: "openai_compatible", model: "mixtral", api_key: "gsk_test",
                             base_url: "https://api.groq.com/openai/v1")
    assert_equal "ok", gateway.stream_chat(system: "s", user: "u")
    assert_requested stub
  end

  test "ollama defaults to the local OpenAI-style endpoint and accepts a bare root" do
    body = sse_body({ choices: [{ delta: { content: "Local " } }] }, { choices: [{ delta: { content: "model" } }] }, "[DONE]")
    stub_request(:post, "http://localhost:11434/v1/chat/completions").to_return(status: 200, body: body)
    assert_equal "Local model", LlmGateway.new(provider: "ollama", model: "llama3.1").stream_chat(system: "s", user: "u")

    stub_request(:post, "http://gpu-box:11434/v1/chat/completions").to_return(status: 200, body: body)
    gateway = LlmGateway.new(provider: "ollama", model: "qwen2.5", base_url: "http://gpu-box:11434")
    assert_equal "http://gpu-box:11434/v1", gateway.base_url
    assert_equal "Local model", gateway.stream_chat(system: "s", user: "u")
  end

  test "gemini, deepseek, mistral, openrouter and xai are wired to RubyLLM" do
    {
      "deepseek" => "https://api.deepseek.com/chat/completions",
      "mistral" => "https://api.mistral.ai/v1/chat/completions",
      "openrouter" => "https://openrouter.ai/api/v1/chat/completions"
    }.each do |provider, url|
      stub_request(:post, url).to_return(status: 200, body: sse_body({ choices: [{ delta: { content: provider } }] }, "[DONE]"))
      gateway = LlmGateway.new(provider: provider, model: "custom-model-1", api_key: "key-#{provider}")
      assert_equal provider, gateway.stream_chat(system: "s", user: "u"), provider
    end

    stub_request(:post, "https://api.x.ai/v1/responses").to_return(status: 200, body: openai_responses_stream("xai"))
    assert_equal "xai", LlmGateway.new(provider: "xai", model: "grok-4.3", api_key: "key-xai").stream_chat(system: "s", user: "u")

    stub_request(:post, %r{\Ahttps://generativelanguage\.googleapis\.com/v1beta/models/gemini-2\.5-flash:streamGenerateContent})
      .to_return(status: 200, body: sse_body({ candidates: [{ content: { parts: [{ text: "gemini" }] } }] }))
    gemini = LlmGateway.new(provider: "gemini", model: "gemini-2.5-flash", api_key: "key-gemini")
    assert_equal "gemini", gemini.stream_chat(system: "s", user: "u")
  end

  test "any provider accepts a custom model id" do
    assert LlmGateway.new(provider: "anthropic", model: "claude-next-preview", api_key: "k")
    assert_raises(LlmGateway::Error) { LlmGateway.new(provider: "openai", model: "bad model id", api_key: "k") }
  end

  test "openai_compatible without base url raises" do
    assert_raises(LlmGateway::Error) do
      LlmGateway.new(provider: "openai_compatible", model: "x", api_key: "k")
    end
  end

  test "missing api key raises" do
    assert_raises(LlmGateway::Error) do
      LlmGateway.new(provider: "openai", model: "x", api_key: nil)
    end
  end

  test "unknown provider raises" do
    assert_raises(LlmGateway::Error) { LlmGateway.new(provider: "nope", model: "x", api_key: "k") }
  end

  test "http error includes the status without exposing the upstream error body" do
    stub_request(:post, OPENAI_RESPONSES)
      .to_return(status: 401, body: '{"error":{"message":"unauthorized credential sk-test"}}',
                 headers: { "Content-Type" => "application/json" })
    err = assert_raises(LlmGateway::Error) { @openai.stream_chat(system: "s", user: "u") }
    assert_match "401", err.message
    refute_includes err.message, "sk-test"
  end

  test "a provider error after partial text terminates the chat without exposing its message" do
    body = sse_body({ choices: [{ delta: { content: "Partial" } }] }, { error: { message: "credential gsk_secret" } })
    stub_request(:post, "https://api.groq.com/openai/v1/chat/completions").to_return(status: 200, body: body)
    gateway = LlmGateway.new(provider: "openai_compatible", model: "m", api_key: "gsk_secret",
                             base_url: "https://api.groq.com/openai/v1")
    deltas = []
    err = assert_raises(LlmGateway::Error) { gateway.stream_chat(system: "s", user: "u") { |text| deltas << text } }
    assert_equal ["Partial"], deltas
    refute_includes err.message, "gsk_secret"
  end

  test "network error raises LlmGateway::Error" do
    stub_request(:post, "http://localhost:11434/v1/chat/completions").to_raise(Errno::ECONNREFUSED)
    err = assert_raises(LlmGateway::Error) do
      LlmGateway.new(provider: "ollama", model: "llama3.1").stream_chat(system: "s", user: "u")
    end
    assert_match(/Could not reach localhost:11434/, err.message)
  end

  test "token usage is published after each generation" do
    stub_request(:post, OPENAI_RESPONSES)
      .to_return(status: 200, body: openai_responses_stream("Hi", input_tokens: 42, output_tokens: 9))
    events = []
    callback = ->(event) { events << event.payload }
    gateway = LlmGateway.new(provider: "openai", model: "gpt-4o-mini", api_key: "sk-test", user_id: 7)
    ActiveSupport::Notifications.subscribed(callback, "openscribe.llm_usage") do
      gateway.stream_chat(system: "s", user: "u")
    end

    assert_equal 1, events.size
    assert_equal({ user_id: 7, provider: "openai", model: "gpt-4o-mini", input_tokens: 42, output_tokens: 9,
                   operation: "generate" }, events.first.except(:model_id))
  end

  test "from_settings reads stored config per user" do
    user = users(:one)
    Setting.put(user, "llm.provider", "ollama")
    Setting.put(user, "llm.model", "qwen2.5")
    Setting.put(users(:two), "llm.provider", "anthropic")
    gateway = LlmGateway.from_settings(user)
    assert_equal "ollama", gateway.provider
    assert_equal "qwen2.5", gateway.model
    error = assert_raises(LlmGateway::Error) { LlmGateway.from_settings(users(:two)) }
    assert_match(/API key is required for Anthropic/, error.message)
  end

  test "each user's request carries only that user's key, even concurrently" do
    one = users(:one)
    two = users(:two)
    Setting.put(one, "llm.api_key", "sk-user-one")
    Setting.put(two, "llm.api_key", "sk-user-two")
    Setting.put(one, "llm.model", "gpt-4o-mini")
    Setting.put(two, "llm.model", "gpt-4o-mini")

    seen = Queue.new
    stub_request(:post, OPENAI_RESPONSES).to_return do |request|
      seen << request.headers["Authorization"]
      sleep 0.01
      { status: 200, body: openai_responses_stream(request.headers["Authorization"].split.last) }
    end

    gateways = { "sk-user-one" => LlmGateway.from_settings(one), "sk-user-two" => LlmGateway.from_settings(two) }
    results = Array.new(6) do |index|
      key = index.even? ? "sk-user-one" : "sk-user-two"
      Thread.new { [key, gateways.fetch(key).stream_chat(system: "s", user: "u")] }
    end.map(&:value)

    results.each { |key, text| assert_equal key, text }
    headers = Array.new(seen.size) { seen.pop }
    assert_equal 3, headers.count("Bearer sk-user-one")
    assert_equal 3, headers.count("Bearer sk-user-two")
    assert_nil RubyLLM.config.openai_api_key, "user keys must never reach the global RubyLLM config"
  end
end
