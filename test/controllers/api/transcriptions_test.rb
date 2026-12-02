require "test_helper"

class ApiTranscriptionsTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    sign_in_as @user
  end

  test "transcribe appends to visit transcript" do
    visit = visits(:one)
    fake = Class.new do
      def transcribe(path, filename: "audio.webm")
        "Doctor: how are you. Patient: fine."
      end
    end.new
    with_gateway(fake) do
      audio = Rack::Test::UploadedFile.new(
        StringIO.new("fake-audio-bytes"), "audio/webm", original_filename: "rec.webm"
      )
      post "/api/transcriptions", params: { audio: audio, visit_id: visit.id }
      assert_response :success
      assert_equal "Doctor: how are you. Patient: fine.", JSON.parse(response.body)["text"]
    end
    assert_includes visit.reload.transcript, "how are you"
  end

  test "transcribe alias route /api/transcribe works" do
    visit = visits(:one)
    fake = Class.new do
      def transcribe(path, filename: "audio.webm")
        "Patient reports mild headache."
      end
    end.new
    with_gateway(fake) do
      audio = Rack::Test::UploadedFile.new(
        StringIO.new("fake-audio-bytes"), "audio/webm", original_filename: "rec.webm"
      )
      post "/api/transcribe", params: { audio: audio, visit_id: visit.id }
      assert_response :success
      body = JSON.parse(response.body)
      assert_equal "Patient reports mild headache.", body["text"]
      assert_equal visit.reload.transcript, body["transcript"]
    end
    assert_includes visit.reload.transcript, "mild headache"
  end

  test "transcribe rejects a multipart field that is not a file" do
    post "/api/transcribe", params: { audio: "not an upload" }
    assert_response :unprocessable_entity
    assert_match(/must be a file/, JSON.parse(response.body)["error"])
  end

  test "gateway error becomes 422" do
    fake = Class.new do
      def transcribe(*)
        raise LlmGateway::Error, "no key"
      end
    end.new
    with_gateway(fake) do
      file = Tempfile.new(["rec", ".webm"])
      file.binmode; file.write("x"); file.close
      audio = Rack::Test::UploadedFile.new(file.path, "audio/webm")
      post "/api/transcriptions", params: { audio: audio }
      assert_response :unprocessable_entity
    end
  end
end
