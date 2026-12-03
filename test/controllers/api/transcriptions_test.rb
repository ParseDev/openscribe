require "test_helper"

class ApiTranscriptionsTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    sign_in_as @user
  end

  def upload
    Rack::Test::UploadedFile.new(StringIO.new("fake-audio-bytes"), "audio/webm", original_filename: "rec.webm")
  end

  def fake_transcriber(text, duration: 3.5)
    Class.new do
      define_method(:transcribe) do |_path, filename: "audio.webm", language: nil|
        Transcription::Result.new(text: text, duration_seconds: duration, provider: "fake", model: "fake-1")
      end
    end.new
  end

  test "transcribe appends to visit transcript and reports the duration" do
    visit = visits(:one)
    with_transcriber(fake_transcriber("Doctor: how are you. Patient: fine.")) do
      post "/api/visits/#{visit.uuid}/transcriptions", params: { audio: upload }
      assert_response :success
      body = JSON.parse(response.body)
      assert_equal "Doctor: how are you. Patient: fine.", body["text"]
      assert_equal 3.5, body["duration_seconds"]
    end
    assert_includes visit.reload.transcript, "how are you"
  end

  test "a visit_id form field also targets the visit" do
    visit = visits(:one)
    with_transcriber(fake_transcriber("Patient reports mild headache.")) do
      post "/api/transcriptions", params: { audio: upload, visit_id: visit.uuid }
      assert_response :success
      body = JSON.parse(response.body)
      assert_equal "Patient reports mild headache.", body["text"]
      assert_equal visit.reload.transcript, body["transcript"]
    end
    assert_includes visit.reload.transcript, "mild headache"
  end

  test "the configured speech-to-text provider is called end to end" do
    Setting.put(@user, "stt.provider", "deepgram")
    Setting.put(@user, "stt.api_key", "dg-user-key")
    body = { metadata: { duration: 2.0 }, results: { channels: [{ alternatives: [{ transcript: "Cough for ten days." }] }] } }
    stub = stub_request(:post, %r{\Ahttps://api\.deepgram\.com/v1/listen})
      .with(headers: { "Authorization" => "Token dg-user-key" })
      .to_return(status: 200, body: JSON.generate(body))
    events = []
    callback = ->(event) { events << event.payload }
    ActiveSupport::Notifications.subscribed(callback, "openscribe.stt_usage") do
      post "/api/transcriptions", params: { audio: upload }
    end
    assert_response :success
    assert_equal "Cough for ten days.", JSON.parse(response.body)["text"]
    assert_requested stub
    assert_equal [{ user_id: @user.id, provider: "deepgram", model: "nova-3", duration_seconds: 2.0 }], events
  end

  test "transcribe rejects a multipart field that is not a file" do
    post "/api/transcriptions", params: { audio: "not an upload" }
    assert_response :unprocessable_entity
    assert_match(/must be a file/, JSON.parse(response.body)["error"])
  end

  test "provider errors become 422" do
    failing = Class.new do
      def transcribe(*, **)
        raise Transcription::Error, "no key"
      end
    end.new
    with_transcriber(failing) do
      post "/api/transcriptions", params: { audio: upload }
      assert_response :unprocessable_entity
      assert_equal "no key", JSON.parse(response.body)["error"]
    end
  end

  test "a missing speech-to-text key is reported" do
    Setting.put(@user, "stt.provider", "soniox")
    post "/api/transcriptions", params: { audio: upload }
    assert_response :unprocessable_entity
    assert_match(/speech-to-text API key/, JSON.parse(response.body)["error"])
  end
end
