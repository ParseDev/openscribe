require "test_helper"

class LlmGatewayTest < ActiveSupport::TestCase
  setup do
    @openai = LlmGateway.new(provider: "openai", model: "gpt-4o-mini", api_key: "sk-test")
  end

  test "openai streaming yields deltas in order" do
    body = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}',
      "",
      'data: {"choices":[{"delta":{"content":" world"}}]}',
      "",
      "data: [DONE]",
      ""
    ].join("\n")
    stub_request(:post, "https://api.openai.com/v1/chat/completions")
      .with(headers: { "authorization" => "Bearer sk-test" })
      .to_return(status: 200, body: body, headers: { "Content-Type" => "text/event-stream" })

    deltas = []
    text = @openai.stream_chat(system: "s", user: "u") { |d| deltas << d }
    assert_equal "Hello world", text
    assert_equal ["Hello", " world"], deltas
  end

  test "anthropic streaming parses content_block_delta" do
    body = [
      'event: content_block_delta',
      'data: {"type":"content_block_delta","delta":{"text":"Alpha"}}',
      "",
      'event: content_block_stop',
      'data: {"type":"content_block_stop","index":0}',
      ""
    ].join("\n")
    gateway = LlmGateway.new(provider: "anthropic", model: "claude-sonnet-4-5", api_key: "sk-ant-test")
    stub_request(:post, "https://api.anthropic.com/v1/messages")
      .with(headers: { "x-api-key" => "sk-ant-test", "anthropic-version" => "2023-06-01" })
      .to_return(status: 200, body: body)

    text = gateway.stream_chat(system: "s", user: "u")
    assert_equal "Alpha", text
  end

  test "ollama parses ndjson message deltas" do
    body = <<~NDJSON
      {"message":{"content":"Local "},"done":false}
      {"message":{"content":"model"},"done":false}
      {"done":true}
    NDJSON
    gateway = LlmGateway.new(provider: "ollama", model: "llama3.1")
    stub_request(:post, "http://localhost:11434/api/chat")
      .to_return(status: 200, body: body)

    text = gateway.stream_chat(system: "s", user: "u")
    assert_equal "Local model", text
  end

  test "openai_compatible uses custom base url" do
    gateway = LlmGateway.new(provider: "openai_compatible", model: "mixtral",
                             api_key: "gsk_test", base_url: "https://api.groq.com/openai/v1")
    stub_request(:post, "https://api.groq.com/openai/v1/chat/completions")
      .to_return(status: 200, body: "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: [DONE]\n\n")
    assert_equal "ok", gateway.stream_chat(system: "s", user: "u")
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

  test "http error includes the status without exposing the upstream error body" do
    stub_request(:post, "https://api.openai.com/v1/chat/completions")
      .to_return(status: 401, body: '{"error":{"message":"unauthorized credential sk-test"}}')
    err = assert_raises(LlmGateway::Error) { @openai.stream_chat(system: "s", user: "u") }
    assert_match "401", err.message
    refute_includes err.message, "sk-test"
  end

  test "a provider error after partial text terminates the chat without exposing its message" do
    stub_request(:post, "https://api.openai.com/v1/chat/completions").to_return(body: <<~SSE)
      data: {"choices":[{"delta":{"content":"Partial"}}]}

      data: {"error":{"message":"credential sk-test"}}
    SSE
    deltas = []
    err = assert_raises(LlmGateway::Error) { @openai.stream_chat(system: "s", user: "u") { |text| deltas << text } }
    assert_equal ["Partial"], deltas
    refute_includes err.message, "sk-test"
  end

  test "transcription posts multipart" do
    file = Tempfile.new(["audio", ".webm"])
    file.binmode; file.write("fake-bytes"); file.close
    stub = stub_request(:post, "https://api.openai.com/v1/audio/transcriptions")
      .to_return(status: 200, body: '{"text":"Doctor greets patient."}')
    gateway = LlmGateway.new(provider: "openai", model: "gpt-4o-mini", api_key: "sk-test",
                             transcription_model: "gpt-4o-transcribe")
    assert_equal "gpt-4o-transcribe", gateway.transcription_model
    assert_equal "Doctor greets patient.", gateway.transcribe(file.path)
    assert_requested stub
  end

  test "transcription unsupported on anthropic" do
    gateway = LlmGateway.new(provider: "anthropic", model: "claude-sonnet-4-5", api_key: "k")
    assert_raises(LlmGateway::Error) { gateway.transcribe("/nope") }
  end

  test "network error raises LlmGateway::Error" do
    gateway = LlmGateway.new(provider: "ollama", model: "llama3.1")
    stub_request(:post, "http://localhost:11434/api/chat").to_raise(Errno::ECONNREFUSED)
    err = assert_raises(LlmGateway::Error) { gateway.stream_chat(system: "s", user: "u") }
    assert_match(/Could not reach localhost:11434/, err.message)
  end

  test "from_settings reads stored config" do
    user = users(:one)
    Setting.put(user, "llm.provider", "ollama")
    Setting.put(user, "llm.model", "qwen2.5")
    Setting.put(user, "llm.transcription_model", "whisper-large")
    Setting.put(users(:two), "llm.provider", "anthropic")
    gateway = LlmGateway.from_settings(user)
    assert_equal "ollama", gateway.provider
    assert_equal "qwen2.5", gateway.model
    assert_equal "whisper-large", gateway.transcription_model
  end
end
