require "test_helper"

class ApiIsolationTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    @other = users(:two)
    @foreign = visits(:other_user_visit)
  end

  def audio
    Rack::Test::UploadedFile.new(StringIO.new("fake-audio-bytes"), "audio/webm", original_filename: "rec.webm")
  end

  test "API requires sign in" do
    [
      [:get, "/api/visits"], [:get, "/api/visits/#{visits(:one).uuid}"], [:post, "/api/visits"],
      [:patch, "/api/visits/#{visits(:one).uuid}"], [:delete, "/api/visits/#{visits(:one).uuid}"],
      [:post, "/api/visits/#{visits(:with_transcript).uuid}/note"], [:get, "/api/settings"],
      [:put, "/api/settings"], [:post, "/api/settings/test"], [:post, "/api/transcriptions"],
      [:post, "/api/visits/#{visits(:one).uuid}/transcriptions"], [:get, "/api/patients/#{patients(:alex).uuid}"],
      [:get, "/api/catalog"], [:get, "/api/me"], [:get, "/api/patients"], [:post, "/api/patients"]
    ].each do |verb, path|
      send(verb, path)
      assert_response :unauthorized, "#{verb} #{path}"
      assert_equal({ "error" => "Sign in required" }, JSON.parse(response.body))
    end
    assert Visit.exists?(visits(:one).id)
  end

  test "workspace redirects to login when signed out; landing and health stay public" do
    get "/visits"
    assert_redirected_to "/login"
    get "/"
    assert_response :success
    get "/up"
    assert_response :success
  end

  test "index only lists the signed-in user's visits" do
    sign_in_as @user
    get "/api/visits"
    names = JSON.parse(response.body).map { |v| v["patient_name"] }
    assert_equal ["Sam Two", "Alex One"], names

    get "/api/visits", params: { q: "riley" }
    assert_equal [], JSON.parse(response.body)
  end

  test "another user's visit is not found for show, update, destroy, generate and transcribe" do
    sign_in_as @user
    get "/api/visits/#{@foreign.uuid}"
    assert_response :not_found

    patch "/api/visits/#{@foreign.uuid}", params: { visit: { patient_name: "Hijacked" } }
    assert_response :not_found

    delete "/api/visits/#{@foreign.uuid}"
    assert_response :not_found

    called = false
    gateway = Object.new
    gateway.define_singleton_method(:model) { "x" }
    gateway.define_singleton_method(:stream_chat) { |**, &blk| called = true; blk.call("## Plan\nStolen\n") }
    gateway.define_singleton_method(:transcribe) { |*, **| called = true; "Injected text" }
    with_gateway(gateway) do
      with_transcriber(gateway) do
        post "/api/visits/#{@foreign.uuid}/note"
        assert_response :not_found

        post "/api/visits/#{@foreign.uuid}/transcriptions", params: { audio: audio }
        assert_response :not_found
      end
    end
    assert_not called, "the provider is never called for a foreign visit"

    @foreign.reload
    assert_equal "Riley Other", @foreign.patient_name
    assert_nil @foreign.note
    assert_not_includes @foreign.transcript, "Injected"
  end

  test "creating a visit assigns the signed-in user and ignores user_id" do
    sign_in_as @user
    post "/api/visits", params: { visit: { patient_name: "Mine", user_id: @other.id } }
    assert_response :created
    assert_equal @user, Visit.find_by!(uuid: JSON.parse(response.body)["id"]).user
  end

  test "settings, settings test and the gateway are per user" do
    Setting.put(@other, "llm.api_key", "other-secret-key")
    Setting.put(@other, "llm.provider", "anthropic")

    sign_in_as @user
    get "/api/settings"
    body = JSON.parse(response.body)
    assert_equal "openai", body["provider"]
    assert_equal false, body["api_key_set"]

    put "/api/settings", params: { settings: { provider: "openai", api_key: "my-key" } }
    assert_response :success
    assert_equal "my-key", Setting.get(@user, "llm.api_key")
    assert_equal "other-secret-key", Setting.get(@other, "llm.api_key")
    assert_equal "anthropic", Setting.get(@other, "llm.provider")

    received = nil
    original = LlmGateway.method(:from_settings)
    LlmGateway.define_singleton_method(:from_settings) do |user|
      received = user
      Object.new.tap { |g| g.define_singleton_method(:test_connection) { true } }
    end
    begin
      post "/api/settings/test"
    ensure
      LlmGateway.define_singleton_method(:from_settings, original)
    end
    assert_response :success
    assert_equal @user, received
  end

  test "generate resolves the user's gateway before streaming" do
    Setting.put(@user, "llm.provider", "openai")
    Setting.put(@user, "llm.api_key", "sk-user-one")
    Setting.put(@other, "llm.provider", "anthropic")
    Setting.put(@other, "llm.api_key", "sk-user-two")
    stub = stub_request(:post, "https://api.openai.com/v1/responses")
      .with(headers: { "authorization" => "Bearer sk-user-one" })
      .to_return(status: 200, body: openai_responses_stream("## Plan\nRest"))

    sign_in_as @user
    post "/api/visits/#{visits(:with_transcript).uuid}/note"
    assert_response :success
    assert_includes response.body, "event: done"
    assert_requested stub
    assert_equal "Rest", visits(:with_transcript).reload.note_sections.first["markdown"]
  end

  test "me returns the signed-in email" do
    sign_in_as @user
    get "/api/me"
    assert_equal "one@example.com", JSON.parse(response.body)["email"]
  end

  test "generate and transcribe are rate limited per user" do
    sign_in_as @user
    gateway = Object.new
    gateway.define_singleton_method(:transcribe) { |*, **| "ok" }
    with_transcriber(gateway) do
      Api::TranscriptionsController::SEGMENTS_PER_HOUR.times do
        post "/api/transcriptions", params: { audio: audio }
        assert_response :success
      end
      post "/api/transcriptions", params: { audio: audio }
      assert_response :too_many_requests
      assert_match(/Too many requests/, JSON.parse(response.body)["error"])
    end

    # Generate has its own budget; a visit without a transcript is a cheap 422.
    30.times do
      post "/api/visits/#{visits(:one).uuid}/note"
      assert_response :unprocessable_entity
    end
    post "/api/visits/#{visits(:one).uuid}/note"
    assert_response :too_many_requests

    # Another user from the same IP is unaffected.
    sign_in_as @other
    post "/api/visits/#{@foreign.uuid}/note", headers: { "Accept" => "application/json" }
    assert_not_equal 429, response.status
  end

  test "transcript over 60,000 characters is rejected with 422 JSON" do
    sign_in_as @user
    patch "/api/visits/#{visits(:one).uuid}", params: { visit: { transcript: "a" * 60_001 } }
    assert_response :unprocessable_entity
    assert_match(/60,000/, JSON.parse(response.body)["errors"].join)

    visits(:one).update!(transcript: "a" * 59_995)
    gateway = Object.new
    gateway.define_singleton_method(:transcribe) { |*, **| "more words" }
    with_transcriber(gateway) do
      post "/api/visits/#{visits(:one).uuid}/transcriptions", params: { audio: audio }
    end
    assert_response :unprocessable_entity
    assert_match(/60,000/, JSON.parse(response.body)["error"])
    assert_equal 59_995, visits(:one).reload.transcript.length
  end

  test "hosted mode hides and rejects ollama" do
    sign_in_as @user
    with_env("HOSTED" => "true") do
      get "/api/catalog"
      assert_not JSON.parse(response.body)["providers"].key?("ollama")

      put "/api/settings", params: { settings: { provider: "ollama" } }
      assert_response :unprocessable_entity
      assert_equal ["Ollama is only available when you self-host OpenScribe."], JSON.parse(response.body)["errors"]

      put "/api/settings", params: { settings: { provider: "openai_compatible", base_url: "http://169.254.169.254/v1" } }
      assert_response :unprocessable_entity
      assert_nil Setting.get(@user, "llm.base_url")
    end
  end
end
