require "test_helper"

class ApiStreamSessionsTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    sign_in_as @user
    Setting.put(@user, "stt.provider", "soniox")
    Setting.put(@user, "stt.model", "stt-rt-v6")
    Setting.put(@user, "stt.api_key", "snx-account-key")
  end

  def json = JSON.parse(response.body)

  def stub_soniox_mint
    stub_request(:post, "https://api.soniox.com/v1/auth/temporary-api-key")
      .with(headers: { "Authorization" => "Bearer snx-account-key" })
      .to_return(status: 201, body: JSON.generate(api_key: "snx_temp_live42", expires_at: 1.minute.from_now.iso8601))
  end

  def with_resolver(resolver)
    previous = Rails.configuration.x.openscribe.provider_resolver
    Rails.configuration.x.openscribe.provider_resolver = resolver
    yield
  ensure
    Rails.configuration.x.openscribe.provider_resolver = previous
  end

  test "mints a soniox session for my visit without exposing the account key" do
    stub = stub_soniox_mint
    assert_difference -> { StreamSession.count }, 1 do
      post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    end
    assert_response :created
    assert_requested stub
    assert_equal "soniox", json["provider"]
    assert_equal "stt-rt-v6", json["model"]
    assert_equal [ "soniox-api-key", "snx_temp_live42" ], json["protocols"]
    assert_equal "wss://stt-rt.soniox.com/transcribe-websocket", json["ws_url"]
    assert_equal 16_000, json["sample_rate"]
    assert_includes response.headers["Cache-Control"], "no-store"
    assert_not_includes response.body, "snx-account-key"
    session = StreamSession.find(json["session_id"])
    assert_equal [ @user.id, visits(:one).id ], [ session.user_id, session.visit_id ]
  end

  test "mints a deepgram session" do
    Setting.put(@user, "stt.provider", "deepgram")
    Setting.put(@user, "stt.model", "nova-3")
    Setting.put(@user, "stt.api_key", "dg-account-key")
    stub_request(:post, "https://api.deepgram.com/v1/auth/grant")
      .to_return(status: 200, body: '{"access_token":"jwt.part.sig","expires_in":60}')
    post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    assert_response :created
    assert_equal [ "bearer", "jwt.part.sig" ], json["protocols"]
    assert_not_includes response.body, "dg-account-key"
  end

  test "requires a signed-in user" do
    sign_out
    post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    assert_response :unauthorized
    assert_not_requested :post, "https://api.soniox.com/v1/auth/temporary-api-key"
  end

  test "providers that do not stream answer 422 so the browser uses batch" do
    Setting.put(@user, "stt.provider", "openai")
    Setting.put(@user, "stt.model", "whisper-1")
    Setting.put(@user, "stt.api_key", "sk-openai")
    post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    assert_response :unprocessable_entity
    assert_equal false, json["streaming"]

    Setting.put(@user, "stt.provider", "soniox")
    Setting.put(@user, "stt.model", "stt-async-v6")
    post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    assert_response :unprocessable_entity
    assert_equal false, json["streaming"]
    assert_equal 0, StreamSession.count
  end

  test "another account's visit is not found and nothing is minted" do
    post "/api/transcriptions/stream_session", params: { visit_id: visits(:other_user_visit).id }, as: :json
    assert_response :not_found
    post "/api/transcriptions/stream_session", as: :json
    assert_response :unprocessable_entity
    assert_not_requested :post, "https://api.soniox.com/v1/auth/temporary-api-key"
    assert_equal 0, StreamSession.count
  end

  test "an authorize! hook denial stops the mint" do
    denying = Class.new(ProviderResolver) do
      def authorize!(_user, operation)
        raise ProviderResolver::Denied.new("No #{operation} today.", status: :payment_required)
      end
    end
    with_resolver(denying) do
      post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    end
    assert_response :payment_required
    assert_equal "No transcribe today.", json["error"]
    assert_not_requested :post, "https://api.soniox.com/v1/auth/temporary-api-key"
  end

  test "a permit_stt! hook denial stops the mint" do
    restricted = Class.new(ProviderResolver) do
      def permit_stt!(_user, provider:, model:)
        raise ProviderError, "#{provider} #{model} is not on your plan."
      end
    end
    with_resolver(restricted) do
      post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    end
    assert_response :unprocessable_entity
    assert_equal "soniox stt-rt-v6 is not on your plan.", json["error"]
    assert_not_requested :post, "https://api.soniox.com/v1/auth/temporary-api-key"
  end

  test "provider mint errors become 422 without the upstream body" do
    stub_request(:post, "https://api.soniox.com/v1/auth/temporary-api-key")
      .to_return(status: 401, body: "invalid key snx-account-key")
    post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    assert_response :unprocessable_entity
    assert_match(/HTTP 401/, json["error"])
    assert_not_includes response.body, "snx-account-key"
  end

  test "finish meters min(reported, wall clock) once and publishes the usage event" do
    session = @user.stream_sessions.create!(visit: visits(:one), provider: "soniox", model: "stt-rt-v6",
                                            created_at: 90.seconds.ago)
    events = []
    callback = ->(event) { events << event.payload }
    ActiveSupport::Notifications.subscribed(callback, "openscribe.stt_usage") do
      post "/api/transcriptions/stream_session/#{session.id}/finish", params: { seconds: 5_000 }, as: :json
      assert_response :success
      assert_in_delta 90, json["metered_seconds"], 2
      post "/api/transcriptions/stream_session/#{session.id}/finish", params: { seconds: 10 }, as: :json
      assert_in_delta 90, json["metered_seconds"], 2
    end
    assert_equal 1, events.size
    payload = events.first
    assert_equal({ visit_id: visits(:one).id, user_id: @user.id, provider: "soniox", model: "stt-rt-v6",
                   streaming: true }, payload.except(:duration_seconds))
    assert_in_delta 90, payload[:duration_seconds], 2
    assert_equal 5_000, session.reload.reported_seconds
  end

  test "finish keeps an honest report under the wall clock" do
    session = @user.stream_sessions.create!(visit: visits(:one), provider: "deepgram", model: "nova-3",
                                            created_at: 2.minutes.ago)
    post "/api/transcriptions/stream_session/#{session.id}/finish", params: { seconds: 61.25 }, as: :json
    assert_equal 61.25, json["metered_seconds"]
  end

  test "another account's session cannot be finished" do
    other = users(:two).stream_sessions.create!(visit: visits(:other_user_visit), provider: "soniox",
                                                model: "stt-rt-v6")
    post "/api/transcriptions/stream_session/#{other.id}/finish", params: { seconds: 1 }, as: :json
    assert_response :not_found
    assert_nil other.reload.finished_at
  end

  test "a new mint closes abandoned sessions up to their last chunk" do
    stub_soniox_mint
    stale = @user.stream_sessions.create!(visit: visits(:one), provider: "soniox", model: "stt-rt-v6",
                                          created_at: 1.hour.ago, last_activity_at: 50.minutes.ago)
    post "/api/transcriptions/stream_session", params: { visit_id: visits(:one).id }, as: :json
    assert_response :created
    stale.reload
    assert stale.finished_at
    assert_in_delta 600, stale.metered_seconds, 2
    assert_nil stale.reported_seconds
  end
end
