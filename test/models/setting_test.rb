require "test_helper"

class SettingTest < ActiveSupport::TestCase
  test "values are encrypted at rest" do
    user = users(:one)
    Setting.put(user, "llm.api_key", "sk-plaintext-should-not-appear")
    row = user.settings.find_by!(key: "llm.api_key")
    raw = Setting.connection.select_value("SELECT value FROM settings WHERE id = #{row.id.to_i}")

    assert raw.present?
    refute_includes raw, "sk-plaintext-should-not-appear"
    assert_equal "sk-plaintext-should-not-appear", row.reload.value
    assert_equal "sk-plaintext-should-not-appear", Setting.get(user, "llm.api_key")
    assert_equal "sk-plaintext-should-not-appear", Setting.values_for(user)["llm.api_key"]
  end

  test "settings are scoped per user" do
    one = users(:one)
    two = users(:two)
    Setting.put(one, "llm.provider", "anthropic")
    Setting.put(one, "llm.api_key", "key-one")

    assert_equal "anthropic", Setting.get(one, "llm.provider")
    assert_equal "openai", Setting.get(two, "llm.provider")
    assert_nil Setting.get(two, "llm.api_key")
    assert_equal false, Setting.safe_view(two)["api_key_set"]
    assert_equal true, Setting.safe_view(one)["api_key_set"]

    Setting.put(two, "llm.provider", "openai_compatible")
    assert_equal "anthropic", Setting.get(one, "llm.provider")
  end
end
