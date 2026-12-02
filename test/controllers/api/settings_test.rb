require "test_helper"

class ApiSettingsTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    sign_in_as @user
  end

  test "show returns safe view" do
    get "/api/settings"
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal false, body["api_key_set"]
    assert body.key?("provider")
  end

  test "update stores settings and masks the key" do
    put "/api/settings", params: { settings: { provider: "openai", model: "gpt-4o",
                                               api_key: "sk-super-secret-value" } }
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal true, body["api_key_set"]
    refute body.key?("api_key_hint")
    refute_includes response.body, "sk-super-secret-value"
    assert_equal "sk-super-secret-value", Setting.get(@user, "llm.api_key")

    # Blank key keeps the stored one.
    put "/api/settings", params: { settings: { api_key: "" } }
    assert_equal "sk-super-secret-value", Setting.get(@user, "llm.api_key")

    put "/api/settings", params: { settings: { api_key: "clear" } }
    assert_nil Setting.get(@user, "llm.api_key")
  end

  test "rejects unknown provider" do
    Setting.put(@user, "llm.api_key", "example-key")
    put "/api/settings", params: { settings: { provider: "unknown", api_key: "clear" } }
    assert_response :unprocessable_entity
    assert_equal "example-key", Setting.get(@user, "llm.api_key")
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
    assert_nil LlmGateway.from_settings(@user).base_url
  end

  test "rejects a model outside the provider catalog and base URLs containing credentials" do
    put "/api/settings", params: { settings: { provider: "openai", model: "unknown" } }
    assert_response :unprocessable_entity
    put "/api/settings", params: { settings: { provider: "openai_compatible", base_url: "https://example-user:example-password@example.test" } }
    assert_response :unprocessable_entity
    refute_includes response.body, "example-password"
    Setting.put(@user, "llm.base_url", "https://example-user:example-password@example.test")
    get "/api/settings"
    assert_nil JSON.parse(response.body)["base_url"]
  end

  test "test connection succeeds and reports errors cleanly" do
    ok_gateway = Class.new do
      def test_connection = true
    end.new
    with_gateway(ok_gateway) do
      post "/api/settings/test"
      assert_response :success
      assert_equal true, JSON.parse(response.body)["ok"]
    end

    bad_gateway = Class.new do
      def test_connection
        raise LlmGateway::Error, "bad credentials"
      end
    end.new
    with_gateway(bad_gateway) do
      post "/api/settings/test"
      assert_response :unprocessable_entity
      body = JSON.parse(response.body)
      assert_equal false, body["ok"]
      assert_includes body["error"], "bad credentials"
    end
  end

  test "catalog lists providers and templates" do
    get "/api/catalog"
    assert_response :success
    body = JSON.parse(response.body)
    assert body["providers"].keys.include?("ollama")
    assert body["templates"].keys.include?("soap")
  end
end
