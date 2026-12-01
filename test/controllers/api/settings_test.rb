require "test_helper"

class ApiSettingsTest < ActionDispatch::IntegrationTest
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
    assert_equal "…alue", body["api_key_hint"]
    refute_includes response.body, "sk-super-secret-value"
    assert_equal "sk-super-secret-value", Setting.get("llm.api_key")

    # Blank key keeps the stored one.
    put "/api/settings", params: { settings: { api_key: "" } }
    assert_equal "sk-super-secret-value", Setting.get("llm.api_key")

    put "/api/settings", params: { settings: { api_key: "clear" } }
    assert_nil Setting.get("llm.api_key")
  end

  test "rejects unknown provider" do
    put "/api/settings", params: { settings: { provider: "hallucination-9000" } }
    assert_response :unprocessable_entity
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
