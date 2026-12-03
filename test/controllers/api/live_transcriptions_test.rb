require "test_helper"

class ApiLiveTranscriptionsTest < ActionDispatch::IntegrationTest
  TEMP_KEY_URL = "https://api.soniox.com/v1/auth/temporary-api-key".freeze

  setup do
    @user = users(:one)
    @visit = visits(:one)
    sign_in_as @user
    Setting.put(@user, "stt.provider", "soniox")
    Setting.put(@user, "stt.api_key", "soniox-user-key")
  end

  def start_session
    stub_request(:post, TEMP_KEY_URL)
      .with(headers: { "Authorization" => "Bearer soniox-user-key" })
      .to_return(status: 201, body: '{"api_key":"temp-key-1","expires_at":"2026-12-03T23:44:12Z"}')
    post "/api/visits/#{@visit.uuid}/live_transcriptions", as: :json
    assert_response :created
    response.parsed_body
  end

  def usage_events
    events = []
    callback = ->(event) { events << event.payload }
    ActiveSupport::Notifications.subscribed(callback, Transcription::USAGE_EVENT) { yield }
    events
  end

  test "start returns a single-use Soniox key for a live stream, never the account key" do
    body = start_session
    assert_equal "soniox", body["provider"]
    assert_equal "wss://stt-rt.soniox.com/transcribe-websocket", body["url"]
    assert_equal "temp-key-1", body["api_key"]
    assert_equal "stt-rt-v6", body["model"]
    assert_equal({ "model" => "stt-rt-v6", "audio_format" => "auto", "enable_speaker_diarization" => true }, body["config"])
    assert_not_includes response.body, "soniox-user-key"

    session = LiveTranscription.find_by!(uuid: body["id"])
    assert_equal [@user, @visit], [session.user, session.visit]
    assert_requested(:post, TEMP_KEY_URL) do |request|
      sent = JSON.parse(request.body)
      sent["usage_type"] == "transcribe_websocket" && sent["single_use"] == true &&
        sent["expires_in_seconds"] == 60 && sent["max_session_duration_seconds"] == 4 * 3600
    end
  end

  test "providers without a live API answer live: false so the browser records in segments" do
    Setting.put(@user, "stt.provider", "openai")
    Setting.put(@user, "stt.api_key", "sk-x")
    post "/api/visits/#{@visit.uuid}/live_transcriptions", as: :json
    assert_response :success
    assert_equal({ "live" => false }, response.parsed_body)
    assert_equal 0, LiveTranscription.count
  end

  test "updates append text, separate a new recording once, and meter only new audio" do
    @visit.update!(transcript: "Earlier part.")
    id = start_session["id"]
    session = LiveTranscription.find_by!(uuid: id)
    session.update_columns(created_at: 2.minutes.ago)

    events = usage_events do
      patch "/api/visits/#{@visit.uuid}/live_transcriptions/#{id}",
            params: { text: "Speaker 1: Hello", audio_seconds: 4.5, separate: true }, as: :json
      assert_response :success
      patch "/api/visits/#{@visit.uuid}/live_transcriptions/#{id}",
            params: { text: " there.", audio_seconds: 10, separate: false }, as: :json
      # Only audio reported for metering, no new words.
      patch "/api/visits/#{@visit.uuid}/live_transcriptions/#{id}",
            params: { text: "", audio_seconds: 12 }, as: :json
    end
    assert_equal "Earlier part.\n\nSpeaker 1: Hello there.", @visit.reload.transcript
    assert_equal "Earlier part.\n\nSpeaker 1: Hello there.", response.parsed_body["transcript"]
    assert_equal [4.5, 5.5, 2.0], events.map { |e| e[:duration_seconds] }
    assert_equal [@visit.id], events.map { |e| e[:visit_id] }.uniq
    assert_equal ["stt-rt-v6"], events.map { |e| e[:model] }.uniq
    assert_in_delta 12.0, session.reload.billed_seconds
  end

  test "reported audio can never exceed the time the session has been open" do
    id = start_session["id"]
    events = usage_events do
      patch "/api/visits/#{@visit.uuid}/live_transcriptions/#{id}",
            params: { text: "Hi", audio_seconds: 3600 }, as: :json
    end
    assert_operator events.sum { |e| e[:duration_seconds] }, :<=, LiveTranscription::CLOCK_SLACK_SECONDS + 5
  end

  test "another user's visit or session is not found" do
    post "/api/visits/#{visits(:other_user_visit).uuid}/live_transcriptions", as: :json
    assert_response :not_found

    id = start_session["id"]
    patch "/api/visits/#{visits(:with_transcript).uuid}/live_transcriptions/#{id}", params: { text: "x" }, as: :json
    assert_response :not_found

    sign_in_as users(:two)
    patch "/api/visits/#{@visit.uuid}/live_transcriptions/#{id}", params: { text: "Injected" }, as: :json
    assert_response :not_found
    assert_not_includes @visit.reload.transcript.to_s, "Injected"
  end

  test "the workspace CSP lets the browser reach the live endpoint" do
    get "/visits"
    assert_includes response.headers["Content-Security-Policy"], "wss://stt-rt.soniox.com"
  end
end
