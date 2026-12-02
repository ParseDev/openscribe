require "test_helper"

# A deployment can restrict models per user by swapping in its own resolver.
class PlanProviderResolver < ProviderResolver
  def llm_providers(user)
    user.email_address.start_with?("one") ? ["openai"] : super
  end

  def llm_models(user, provider)
    provider == "openai" ? ["gpt-4o-mini"] : super
  end

  def permit_llm!(user, provider:, model:)
    super
    return if model.blank? || llm_models(user, provider).include?(model)

    raise ProviderError, "Your plan does not include #{model}."
  end

  def llm_config(user)
    super.tap { |config| config.model = "gpt-4o-mini" if config.provider == "openai" }
  end
end

class ProviderResolverTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    sign_in_as @user
  end

  def with_resolver(name)
    previous = Rails.configuration.x.openscribe.provider_resolver
    Rails.configuration.x.openscribe.provider_resolver = name
    yield
  ensure
    Rails.configuration.x.openscribe.provider_resolver = previous
  end

  test "the default resolver is ProviderResolver" do
    assert_instance_of ProviderResolver, ProviderResolver.current
  end

  test "a configured resolver narrows the catalog, refuses other models and overrides the model" do
    with_resolver("PlanProviderResolver") do
      get "/api/catalog"
      body = JSON.parse(response.body)
      assert_equal ["openai"], body["providers"].keys
      assert_equal ["gpt-4o-mini"], body["providers"]["openai"]["models"]

      put "/api/settings", params: { settings: { provider: "anthropic" } }
      assert_response :unprocessable_entity

      put "/api/settings", params: { settings: { provider: "openai", model: "gpt-5" } }
      assert_response :unprocessable_entity
      assert_equal ["Your plan does not include gpt-5."], JSON.parse(response.body)["errors"]

      Setting.put(@user, "llm.model", "gpt-5")
      Setting.put(@user, "llm.api_key", "sk-test")
      assert_equal "gpt-4o-mini", LlmGateway.from_settings(@user).model
    end
  end
end
