require "test_helper"

class ManagedSettingsTest < ActionDispatch::IntegrationTest
  MANAGED = {
    "OPENSCRIBE_LLM_PROVIDER" => "anthropic",
    "OPENSCRIBE_LLM_MODEL" => "claude-sonnet-4-5",
    "OPENSCRIBE_LLM_API_KEY" => "sk-ant-admin-secret",
    "OPENSCRIBE_STT_PROVIDER" => "deepgram",
    "OPENSCRIBE_STT_API_KEY" => "dg-admin-secret",
    "OPENSCRIBE_STT_MODEL" => "nova-3-medical"
  }.freeze

  setup do
    @user = users(:one)
    sign_in_as @user
  end

  def json = JSON.parse(response.body)

  test "managed values are shown as locked and keys never reach the browser" do
    with_managed(MANAGED) do
      get "/api/settings"
      assert_response :success
      assert_equal "anthropic", json["provider"]
      assert_equal "claude-sonnet-4-5", json["model"]
      assert_equal true, json["api_key_set"]
      assert_equal "deepgram", json["stt_provider"]
      assert_equal "nova-3-medical", json["stt_model"]
      assert_equal true, json["stt_api_key_set"]
      assert_equal %w[provider model api_key stt_provider stt_model stt_api_key].sort, json["managed"].sort

      get "/api/catalog"
      assert_equal ["anthropic"], json["providers"].keys
      assert_equal ["claude-sonnet-4-5"], json["providers"]["anthropic"]["models"]
      assert_equal ["deepgram"], json["stt_providers"].keys
      %w[sk-ant-admin-secret dg-admin-secret].each { |secret| refute_includes response.body, secret }
    end
  end

  test "the API refuses to change a managed value" do
    with_managed(MANAGED) do
      put "/api/settings", params: { settings: { provider: "openai" } }
      assert_response :unprocessable_entity
      assert_equal ["The provider is set by your administrator."], json["errors"]

      put "/api/settings", params: { settings: { api_key: "sk-mine" } }
      assert_response :unprocessable_entity
      put "/api/settings", params: { settings: { api_key: "clear" } }
      assert_response :unprocessable_entity
      put "/api/settings", params: { settings: { stt_model: "nova-2" } }
      assert_response :unprocessable_entity
      put "/api/settings", params: { settings: { stt_api_key: "dg-mine" } }
      assert_response :unprocessable_entity
      assert_nil Setting.get(@user, "llm.api_key")
      assert_nil Setting.get(@user, "stt.api_key")

      # Echoing the managed value back, or changing an unmanaged field, is fine.
      put "/api/settings", params: { settings: { provider: "anthropic", template: "full" } }
      assert_response :success
      assert_equal "full", Setting.get(@user, "llm.template")
    end
  end

  test "requests use the managed provider, model and key for every user" do
    Setting.put(@user, "llm.provider", "openai")
    Setting.put(@user, "llm.api_key", "sk-user-own")
    with_managed(MANAGED) do
      gateway = LlmGateway.from_settings(@user)
      assert_equal "anthropic", gateway.provider
      assert_equal "claude-sonnet-4-5", gateway.model
      stub = stub_request(:post, "https://api.anthropic.com/v1/messages")
        .with(headers: { "x-api-key" => "sk-ant-admin-secret" })
        .to_return(status: 200, body: sse_body(
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
          { type: "message_stop" }
        ))
      assert gateway.test_connection
      assert_requested stub

      transcriber = Transcription.from_settings(users(:two))
      assert_instance_of Transcription::Deepgram, transcriber
      assert_equal "nova-3-medical", transcriber.model
    end
  end

  test "an administrator may pin a local endpoint even on a hosted instance" do
    with_managed("OPENSCRIBE_LLM_PROVIDER" => "ollama", "OPENSCRIBE_LLM_BASE_URL" => "http://10.0.0.5:11434/v1",
                 "OPENSCRIBE_LLM_MODEL" => "llama3.1") do
      with_env("HOSTED" => "true") do
        gateway = LlmGateway.from_settings(@user)
        assert_equal "http://10.0.0.5:11434/v1", gateway.base_url
        get "/api/catalog"
        assert_equal ["ollama"], json["providers"].keys
      end
    end
  end

  test "a pinned provider alone still lets users bring their own key" do
    with_managed("OPENSCRIBE_LLM_PROVIDER" => "openai") do
      put "/api/settings", params: { settings: { api_key: "sk-user" } }
      assert_response :success
      assert_equal ["provider"], json["managed"]
      assert_equal "sk-user", Setting.get(@user, "llm.api_key")
    end
  end
end
