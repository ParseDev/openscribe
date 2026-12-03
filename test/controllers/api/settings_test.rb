require "test_helper"

class ApiSettingsTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    sign_in_as @user
  end

  def json = JSON.parse(response.body)

  test "show returns safe view" do
    get "/api/settings"
    assert_response :success
    assert_equal false, json["api_key_set"]
    assert_equal "openai", json["provider"]
    assert_equal "openai", json["stt_provider"]
    assert_equal [], json["managed"]
  end

  test "update stores settings and masks the key" do
    put "/api/settings", params: { settings: { provider: "openai", model: "gpt-4o",
                                               api_key: "sk-sup...alue" } }
    assert_response :success
    assert_equal true, json["api_key_set"]
    refute_includes response.body, "sk-sup...alue"
    assert_equal "sk-sup...alue", Setting.get(@user, "llm.api_key")

    # Blank key keeps the stored one.
    put "/api/settings", params: { settings: { api_key: "" } }
    assert_equal "sk-sup...alue", Setting.get(@user, "llm.api_key")

    put "/api/settings", params: { settings: { api_key: "clear" } }
    assert_nil Setting.get(@user, "llm.api_key")
  end

  test "any provider from the registry can be chosen with a listed or custom model" do
    put "/api/settings", params: { settings: { provider: "gemini", model: "gemini-2.5-flash", api_key: "g-key" } }
    assert_response :success
    assert_equal "gemini", json["provider"]
    assert_equal "gemini-2.5-flash", json["model"]

    put "/api/settings", params: { settings: { provider: "mistral", model: "my-fine-tune-2026" } }
    assert_response :success
    assert_equal "my-fine-tune-2026", Setting.get(@user, "llm.model")
    assert_nil Setting.get(@user, "llm.api_key"), "switching provider drops the old key"
  end

  test "rejects unknown provider and malformed model ids" do
    Setting.put(@user, "llm.api_key", "example-key")
    put "/api/settings", params: { settings: { provider: "unknown", api_key: "clear" } }
    assert_response :unprocessable_entity
    assert_equal "example-key", Setting.get(@user, "llm.api_key")

    put "/api/settings", params: { settings: { provider: "openai", model: "bad model; drop" } }
    assert_response :unprocessable_entity
  end

  test "changing the compatible endpoint or provider drops its previous credential" do
    Setting.put(@user, "llm.provider", "openai_compatible")
    Setting.put(@user, "llm.base_url", "https://old.example.test/v1")
    Setting.put(@user, "llm.api_key", "example-key")

    put "/api/settings", params: { settings: { base_url: "https://new.example.test/v1" } }
    assert_response :success
    assert_nil Setting.get(@user, "llm.api_key")

    Setting.put(@user, "llm.api_key", "other-example-key")
    put "/api/settings", params: { settings: { provider: "ollama" } }
    assert_response :success
    assert_nil Setting.get(@user, "llm.api_key")
    assert_nil Setting.get(@user, "llm.base_url")
    assert_nil LlmGateway.from_settings(@user).base_url
  end

  test "rejects base URLs containing credentials" do
    put "/api/settings", params: { settings: { provider: "openai_compatible", base_url: "https://example-user:***@example.test" } }
    assert_response :unprocessable_entity
    refute_includes response.body, "example-password"
    Setting.put(@user, "llm.base_url", "https://example-user:***@example.test")
    get "/api/settings"
    assert_nil json["base_url"]
  end

  test "hosted instances refuse private chat and speech-to-text base URLs" do
    with_env("HOSTED" => "true") do
      put "/api/settings", params: { settings: { provider: "openai_compatible", base_url: "http://127.0.0.1:8000/v1" } }
      assert_response :unprocessable_entity
      assert_match(/private or local network/, json["errors"].first)

      put "/api/settings", params: { settings: { stt_provider: "openai_compatible", stt_base_url: "http://169.254.169.254/v1" } }
      assert_response :unprocessable_entity
      assert_match(/private or local network/, json["errors"].first)
      assert_nil Setting.get(@user, "stt.base_url")

      put "/api/settings", params: { settings: { provider: "ollama" } }
      assert_response :unprocessable_entity
    end
  end

  test "speech-to-text settings are stored separately and the key is never returned" do
    Setting.put(@user, "llm.api_key", "sk-chat")
    put "/api/settings", params: { settings: { stt_provider: "soniox", stt_api_key: "soniox-secret" } }
    assert_response :success
    assert_equal "soniox", json["stt_provider"]
    assert_equal true, json["stt_api_key_set"]
    assert_equal false, json["stt_uses_llm_key"]
    assert_equal "stt-async-v6", json["transcription_model"]
    refute_includes response.body, "soniox-secret"
    assert_equal "soniox-secret", Setting.get(@user, "stt.api_key")
    assert_equal "sk-chat", Setting.get(@user, "llm.api_key")

    put "/api/settings", params: { settings: { stt_provider: "deepgram", stt_model: "nova-3-medical" } }
    assert_response :success
    assert_nil Setting.get(@user, "stt.api_key"), "switching speech-to-text provider drops its key"
    assert_equal "nova-3-medical", json["stt_model"]

    put "/api/settings", params: { settings: { stt_provider: "nope" } }
    assert_response :unprocessable_entity
  end

  test "stt_streaming is true only for a streaming model with a key" do
    get "/api/settings"
    assert_equal false, json["stt_streaming"]

    put "/api/settings", params: { settings: { stt_provider: "soniox", stt_model: "stt-rt-v6" } }
    assert_equal false, json["stt_streaming"], "no key yet"

    put "/api/settings", params: { settings: { stt_api_key: "snx-test-key" } }
    assert_equal true, json["stt_streaming"]
    refute_includes response.body, "snx-test-key"

    put "/api/settings", params: { settings: { stt_provider: "openai", stt_model: "whisper-1" } }
    assert_equal false, json["stt_streaming"]
  end

  test "OpenAI speech to text reuses the OpenAI chat key when its own key is blank" do
    put "/api/settings", params: { settings: { provider: "openai", api_key: "sk-chat", stt_provider: "openai" } }
    assert_response :success
    assert_equal true, json["stt_uses_llm_key"]
    assert_equal false, json["stt_api_key_set"]
  end

  test "older clients' transcription_model sets the speech-to-text model" do
    put "/api/settings", params: { settings: { transcription_model: "gpt-4o-transcribe" } }
    assert_response :success
    assert_equal "gpt-4o-transcribe", Setting.get(@user, "stt.model")
    assert_equal "gpt-4o-transcribe", json["transcription_model"]
  end

  test "test connection succeeds and reports errors cleanly" do
    ok_gateway = Class.new do
      def test_connection = true
    end.new
    with_gateway(ok_gateway) do
      post "/api/settings/test"
      assert_response :success
      assert_equal true, json["ok"]
    end

    bad_gateway = Class.new do
      def test_connection
        raise LlmGateway::Error, "bad credentials"
      end
    end.new
    with_gateway(bad_gateway) do
      post "/api/settings/test"
      assert_response :unprocessable_entity
      assert_equal false, json["ok"]
      assert_includes json["error"], "bad credentials"
    end
  end

  test "test connection runs a real request through RubyLLM" do
    Setting.put(@user, "llm.api_key", "sk-test")
    Setting.put(@user, "llm.model", "gpt-4o-mini")
    stub_request(:post, "https://api.openai.com/v1/responses").to_return(status: 200, body: openai_responses_stream("OK"))
    post "/api/settings/test"
    assert_response :success
  end

  test "catalog lists providers and models from the registry, speech-to-text providers and templates" do
    get "/api/catalog"
    assert_response :success
    providers = json["providers"]
    %w[openai anthropic gemini deepseek mistral openrouter ollama openai_compatible].each do |key|
      assert providers.key?(key), key
      assert providers[key]["custom_model"], key
    end
    assert_includes providers["anthropic"]["models"], "claude-sonnet-4-5"
    assert_includes providers["openai"]["models"], providers["openai"]["default"]
    refute providers["openai"]["models"].any? { |id| id.match?(/whisper|tts|embedding|realtime/) }
    assert_equal false, providers["ollama"]["needs_key"]
    assert_equal true, providers["openai_compatible"]["needs_base_url"]
    assert_equal %w[openai openai_compatible deepgram soniox assemblyai], json["stt_providers"].keys
    assert_equal "stt-async-v6", json["stt_providers"]["soniox"]["default"]
    assert_equal "nova-3", json["stt_providers"]["deepgram"]["default"]
    assert json["templates"].key?("soap")
  end

  test "hosted catalogs hide ollama" do
    with_env("HOSTED" => "true") do
      get "/api/catalog"
      refute json["providers"].key?("ollama")
    end
  end
end
