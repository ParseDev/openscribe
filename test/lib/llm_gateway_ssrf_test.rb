require "test_helper"

class LlmGatewaySsrfTest < ActiveSupport::TestCase
  def with_resolution(map)
    original = LlmGateway.method(:resolve_host)
    LlmGateway.define_singleton_method(:resolve_host) do |host|
      map.fetch(host) { original.call(host) }
    end
    yield
  ensure
    LlmGateway.define_singleton_method(:resolve_host, original)
  end

  test "self-hosted instances accept private and local base URLs" do
    with_env("HOSTED" => nil) do
      assert_equal [], LlmGateway.validate_base_url!("http://localhost:11434")
      assert_equal [], LlmGateway.validate_base_url!("http://192.168.1.20:8000/v1")
      assert LlmGateway.new(provider: "ollama", model: "llama3.1")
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
        error = assert_raises(LlmGateway::Error, "expected #{url} to be rejected") do
          LlmGateway.validate_base_url!(url)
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
          assert_raises(LlmGateway::Error) { LlmGateway.validate_base_url!("https://#{name}.example.test/v1") }
        end
      end
      assert_raises(LlmGateway::Error) { LlmGateway.validate_base_url!("http://localhost:11434") }
    end
  end

  test "hosted instances accept public addresses and return them for pinning" do
    with_env("HOSTED" => "true") do
      with_resolution("api.example.test" => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]) do
        assert_equal ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"],
                     LlmGateway.validate_base_url!("https://api.example.test/v1")
        gateway = LlmGateway.new(provider: "openai_compatible", model: "anything", api_key: "k",
                                 base_url: "https://api.example.test/v1")
        assert_equal "https://api.example.test/v1", gateway.base_url
      end
      assert_equal ["8.8.8.8"], LlmGateway.validate_base_url!("https://8.8.8.8/v1")
    end
  end

  test "hosted instances reject hosts that do not resolve" do
    with_env("HOSTED" => "true") do
      with_resolution("missing.example.test" => []) do
        error = assert_raises(LlmGateway::Error) { LlmGateway.validate_base_url!("https://missing.example.test") }
        assert_match(/Could not resolve/, error.message)
      end
    end
  end

  test "hosted instances refuse the ollama provider" do
    with_env("HOSTED" => "true") do
      error = assert_raises(LlmGateway::Error) { LlmGateway.new(provider: "ollama", model: "llama3.1") }
      assert_equal "Ollama is only available when you self-host OpenScribe.", error.message
    end
  end

  test "the gateway does not follow redirects" do
    stub_request(:post, "https://api.openai.com/v1/chat/completions")
      .to_return(status: 302, headers: { "Location" => "http://169.254.169.254/latest/meta-data" })
    redirect_target = stub_request(:any, /169\.254\.169\.254/)
    gateway = LlmGateway.new(provider: "openai", model: "gpt-4o-mini", api_key: "sk-test")
    error = assert_raises(LlmGateway::Error) { gateway.stream_chat(system: "s", user: "u") }
    assert_match(/HTTP 302/, error.message)
    assert_not_requested redirect_target
  end
end
