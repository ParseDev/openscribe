require "test_helper"

# A resolver that refuses requests and locks fields per user.
class LimitedProviderResolver < ProviderResolver
  def authorize!(user, operation)
    return true unless user.email_address.start_with?("one")

    raise Denied.new("Limit reached for #{operation}.", status: :payment_required,
                     details: { link: { label: "Learn more", href: "/help" } })
  end

  def managed_fields(user)
    super + %w[api_key model]
  end

  def llm_config(user)
    super.tap do |config|
      config.provider = "openai"
      config.model = "gpt-4o-mini"
      config.api_key = "sk-server"
    end
  end
end

class ProviderResolverHooksTest < ActionDispatch::IntegrationTest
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

  test "the default resolver allows every request" do
    assert ProviderResolver.new.authorize!(@user, :generate)
  end

  test "authorize! refuses note generation with the resolver's status and details" do
    visit = @user.visits.first
    visit.update!(transcript: "Patient has a cough.")
    with_resolver("LimitedProviderResolver") do
      post "/api/visits/#{visit.uuid}/note", as: :json
    end
    assert_response :payment_required
    body = response.parsed_body
    assert_equal "Limit reached for generate.", body["error"]
    assert_equal "/help", body.dig("link", "href")
  end

  test "authorize! refuses a live session, and an update saves the words then answers 402" do
    visit = @user.visits.first
    with_resolver("LimitedProviderResolver") do
      post "/api/visits/#{visit.uuid}/live_transcriptions", as: :json
      assert_response :payment_required
      assert_equal "Limit reached for transcribe.", response.parsed_body["error"]

      session = @user.live_transcriptions.create!(visit: visit, provider: "soniox", model: "stt-rt-v6")
      patch "/api/visits/#{visit.uuid}/live_transcriptions/#{session.uuid}",
            params: { text: "Last words.", audio_seconds: 2 }, as: :json
    end
    assert_response :payment_required
    assert_equal "/help", response.parsed_body.dig("link", "href")
    assert_equal visit.reload.transcript, response.parsed_body["transcript"]
    assert visit.transcript.end_with?("Last words.")
  end

  test "authorize! refuses transcription before the provider is called" do
    audio = Rack::Test::UploadedFile.new(StringIO.new("RIFF"), "audio/webm", original_filename: "a.webm")
    with_resolver("LimitedProviderResolver") do
      post "/api/transcriptions", params: { audio: audio }
    end
    assert_response :payment_required
    assert_equal "Limit reached for transcribe.", response.parsed_body["error"]
  end

  test "authorize! refuses the connection test" do
    with_resolver("LimitedProviderResolver") { post "/api/settings/test", as: :json }
    assert_response :payment_required
  end

  test "fields locked by the resolver are reported and ignored on update" do
    with_managed do
      with_resolver("LimitedProviderResolver") do
        get "/api/settings", as: :json
        assert_includes response.parsed_body["managed"], "api_key"
        assert_equal "gpt-4o-mini", response.parsed_body["model"]
        assert response.parsed_body["api_key_set"]
        refute_includes response.body, "sk-server"

        put "/api/settings", params: { settings: { api_key: "sk-user", model: "gpt-4o" } }, as: :json
        assert_response :success
        assert_nil Setting.get(@user, "llm.api_key")

        get "/api/catalog", as: :json
        assert_includes response.parsed_body["managed"], "model"
      end
    end
  end

  test "the catalog reports the resolver's default model" do
    resolver = Class.new(ProviderResolver) do
      def default_llm_model(_user, provider) = provider == "anthropic" ? "claude-custom-1" : super
    end
    with_resolver(resolver) { get "/api/catalog", as: :json }
    assert_equal "claude-custom-1", response.parsed_body.dig("providers", "anthropic", "default")
    Setting.put(@user, "llm.provider", "anthropic")
    with_managed { assert_equal "claude-custom-1", resolver.new.llm_config(@user).model }
  end

  test "account links from config are exposed to the workspace" do
    previous = Rails.configuration.x.openscribe.account_links
    Rails.configuration.x.openscribe.account_links = [{ label: "Help", href: "/help" }]
    get "/visits"
    assert_response :success
    assert_includes response.body, 'name="openscribe-account-links"'
    assert_includes response.body, "/help"
  ensure
    Rails.configuration.x.openscribe.account_links = previous
  end
end
