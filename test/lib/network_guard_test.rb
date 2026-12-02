require "test_helper"

class NetworkGuardTest < ActiveSupport::TestCase
  def with_resolution(map)
    original = NetworkGuard.method(:resolve_host)
    NetworkGuard.define_singleton_method(:resolve_host) do |host|
      map.fetch(host) { original.call(host) }
    end
    yield
  ensure
    NetworkGuard.define_singleton_method(:resolve_host, original)
  end

  # WebMock swaps Net::HTTP for a subclass, so a spy defined on it can be
  # removed again without touching the real class.
  def capture_pins
    klass = Net::HTTP
    raise "expected WebMock's Net::HTTP subclass" if klass.instance_method(:ipaddr=).owner == klass

    pinned = []
    klass.define_method(:ipaddr=) do |address|
      pinned << address
      super(address)
    end
    pinned
  end

  def release_pins
    Net::HTTP.send(:remove_method, :ipaddr=) if Net::HTTP.instance_method(:ipaddr=).owner == Net::HTTP
  end

  test "self-hosted instances accept private and local base URLs" do
    with_env("HOSTED" => nil) do
      assert_equal [], NetworkGuard.validate_base_url!("http://localhost:11434")
      assert_equal [], NetworkGuard.validate_base_url!("http://192.168.1.20:8000/v1")
      assert LlmGateway.new(provider: "ollama", model: "llama3.1")
      assert Transcription.build(provider: "openai_compatible", base_url: "http://127.0.0.1:8080/v1")
    end
  end

  test "hosted instances reject private, loopback, link-local, CGNAT and unspecified literals" do
    blocked = %w[
      http://127.0.0.1 http://127.8.9.10:8080/v1 http://10.1.2.3 http://172.16.0.5 http://172.31.255.255
      http://192.168.0.10 http://169.254.169.254/latest http://100.64.0.1 http://100.127.255.254
      http://0.0.0.0 http://[::1] http://[::] http://[fe80::1] http://[fd00::1] http://[fc00::abcd]
      http://[::ffff:127.0.0.1] http://[::ffff:169.254.169.254] http://224.0.0.1
    ]
    with_env("HOSTED" => "true") do
      blocked.each do |url|
        error = assert_raises(ProviderError, "expected #{url} to be rejected") do
          NetworkGuard.validate_base_url!(url)
        end
        assert_match(/private or local network/, error.message)
      end
    end
  end

  test "hosted instances reject hostnames that resolve to any private address" do
    with_env("HOSTED" => "true") do
      with_resolution(
        "rebind.example.test" => ["93.184.216.34", "10.0.0.7"],
        "v6-local.example.test" => ["fd12:3456::1"],
        "metadata.example.test" => ["169.254.169.254"]
      ) do
        %w[rebind v6-local metadata].each do |name|
          assert_raises(ProviderError) { NetworkGuard.validate_base_url!("https://#{name}.example.test/v1") }
        end
      end
      assert_raises(ProviderError) { NetworkGuard.validate_base_url!("http://localhost:11434") }
    end
  end

  test "hosted instances accept public addresses and return them for pinning" do
    with_env("HOSTED" => "true") do
      with_resolution("api.example.test" => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]) do
        assert_equal ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"],
                     NetworkGuard.validate_base_url!("https://api.example.test/v1")
        gateway = LlmGateway.new(provider: "openai_compatible", model: "anything", api_key: "k",
                                 base_url: "https://api.example.test/v1")
        assert_equal "https://api.example.test/v1", gateway.base_url
      end
      assert_equal ["8.8.8.8"], NetworkGuard.validate_base_url!("https://8.8.8.8/v1")
    end
  end

  test "hosted instances reject hosts that do not resolve" do
    with_env("HOSTED" => "true") do
      with_resolution("missing.example.test" => []) do
        error = assert_raises(ProviderError) { NetworkGuard.validate_base_url!("https://missing.example.test") }
        assert_match(/Could not resolve/, error.message)
      end
    end
  end

  test "administrator-managed base URLs skip the private network check" do
    with_env("HOSTED" => "true") do
      assert_equal [], NetworkGuard.validate_base_url!("http://10.0.0.5:8000/v1", trusted: true)
    end
  end

  test "hosted instances refuse the ollama provider and private chat endpoints" do
    with_env("HOSTED" => "true") do
      error = assert_raises(LlmGateway::Error) { LlmGateway.new(provider: "ollama", model: "llama3.1") }
      assert_equal "Ollama is only available when you self-host OpenScribe.", error.message
      assert_raises(LlmGateway::Error) do
        LlmGateway.new(provider: "openai_compatible", model: "m", api_key: "k", base_url: "http://169.254.169.254/v1")
      end
    end
  end

  test "hosted instances refuse a private speech-to-text base URL" do
    with_env("HOSTED" => "true") do
      %w[http://127.0.0.1:8080/v1 http://169.254.169.254/latest http://[::1]:9000].each do |url|
        error = assert_raises(Transcription::Error, url) do
          Transcription.build(provider: "openai_compatible", base_url: url, api_key: "k")
        end
        assert_match(/private or local network/, error.message)
      end
    end
  end

  test "the speech-to-text connection is pinned to the vetted address" do
    with_env("HOSTED" => "true") do
      with_resolution("stt.example.test" => ["93.184.216.34"]) do
        adapter = Transcription.build(provider: "openai_compatible", base_url: "https://stt.example.test/v1",
                                      api_key: "k", model: "whisper-large-v3")
        pinned = capture_pins
        stub_request(:post, "https://stt.example.test/v1/audio/transcriptions")
          .to_return(status: 200, body: '{"text":"pinned"}')
        assert_equal "pinned", adapter.transcribe(StringIO.new("bytes"), filename: "a.webm").text
        assert_equal ["93.184.216.34"], pinned
      ensure
        release_pins
      end
    end
  end

  test "the chat connection is pinned to the vetted address" do
    with_env("HOSTED" => "true") do
      with_resolution("llm.example.test" => ["93.184.216.34"]) do
        gateway = LlmGateway.new(provider: "openai_compatible", model: "m", api_key: "k",
                                 base_url: "https://llm.example.test/v1")
        pinned = capture_pins
        stub_request(:post, "https://llm.example.test/v1/chat/completions")
          .to_return(status: 200, body: sse_body({ choices: [{ delta: { content: "ok" } }] }, "[DONE]"))
        assert_equal "ok", gateway.stream_chat(system: "s", user: "u")
        assert_equal ["93.184.216.34"], pinned
        assert_nil NetworkGuard.pinned_address_for("llm.example.test"), "pins must not outlive the call"
      ensure
        release_pins
      end
    end
  end

  test "chat requests do not follow redirects" do
    stub_request(:post, "https://api.openai.com/v1/responses")
      .to_return(status: 302, headers: { "Location" => "http://169.254.169.254/latest/meta-data" })
    redirect_target = stub_request(:any, /169\.254\.169\.254/)
    gateway = LlmGateway.new(provider: "openai", model: "gpt-4o-mini", api_key: "sk-test")
    assert_raises(LlmGateway::Error) { gateway.stream_chat(system: "s", user: "u") }
    assert_not_requested redirect_target
  end
end
