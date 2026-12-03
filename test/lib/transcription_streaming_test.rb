require "test_helper"

class TranscriptionStreamingTest < ActiveSupport::TestCase
  def soniox(model: "stt-rt-v6", key: "snx-account-key")
    Transcription.build(provider: "soniox", model: model, api_key: key, user_id: 7)
  end

  def deepgram(model: "nova-3", key: "dg-account-key")
    Transcription.build(provider: "deepgram", model: model, api_key: key)
  end

  test "only soniox real-time models and deepgram stream" do
    assert soniox.streaming?
    assert_not soniox(model: "stt-async-v6").streaming?
    assert deepgram.streaming?
    assert deepgram(model: "nova-2").streaming?
    assert_not Transcription.build(provider: "openai", api_key: "sk-x").streaming?
    assert_not Transcription.build(provider: "assemblyai", api_key: "aai-x").streaming?
    compatible = Transcription.build(provider: "openai_compatible", base_url: "https://api.groq.com/openai/v1",
                                     api_key: "gsk", model: "whisper-large-v3")
    assert_not compatible.streaming?
    assert_raises(Transcription::Error) { compatible.streaming_session }
  end

  test "the catalog marks streaming providers and their streaming default" do
    catalog = Transcription.as_json
    assert_equal true, catalog["soniox"]["streaming"]
    assert_equal "stt-rt-v6", catalog["soniox"]["streaming_default"]
    assert_equal %w[stt-rt-v6], catalog["soniox"]["streaming_models"]
    assert_equal "stt-async-v6", catalog["soniox"]["default"]
    assert_equal "nova-3", catalog["deepgram"]["streaming_default"]
    assert_equal false, catalog["openai"]["streaming"]
    assert_nil catalog["openai"]["streaming_default"]
  end

  test "soniox mints a temporary key and never returns the account key" do
    stub = stub_request(:post, "https://api.soniox.com/v1/auth/temporary-api-key")
      .with(headers: { "Authorization" => "Bearer snx-account-key", "Content-Type" => "application/json" }) { |request|
        body = JSON.parse(request.body)
        body["usage_type"] == "transcribe_websocket" && body["expires_in_seconds"] == 60 &&
          body["max_session_duration_seconds"] == 14_400 && body["client_reference_id"] == "user-7"
      }
      .to_return(status: 201, body: JSON.generate(api_key: "temp:snx_abc123", expires_at: "2026-12-03T10:01:00Z"))

    session = soniox.streaming_session(language: "fr-CA")
    assert_requested stub
    assert_equal "wss://stt-rt.soniox.com/transcribe-websocket", session[:ws_url]
    assert_equal [], session[:protocols]
    assert_equal "temp:snx_abc123", session[:config][:api_key]
    assert_equal "stt-rt-v6", session[:config][:model]
    assert_equal "pcm_s16le", session[:config][:audio_format]
    assert_equal 16_000, session[:config][:sample_rate]
    assert_equal 1, session[:config][:num_channels]
    assert session[:config][:enable_speaker_diarization]
    assert_equal [ "fr" ], session[:config][:language_hints]
    assert_equal "2026-12-03T10:01:00Z", session[:expires_at]
    assert_not_includes JSON.generate(session), "snx-account-key"
  end

  test "soniox mint errors carry only the status" do
    stub_request(:post, "https://api.soniox.com/v1/auth/temporary-api-key")
      .to_return(status: 401, body: '{"error_message":"bad key snx-account-key"}')
    error = assert_raises(Transcription::Error) { soniox.streaming_session }
    assert_match(/HTTP 401/, error.message)
    assert_not_includes error.message, "snx-account-key"
    assert_not_includes error.message, "bad key"
  end

  test "soniox rejects a missing or malformed temporary key" do
    stub_request(:post, "https://api.soniox.com/v1/auth/temporary-api-key")
      .to_return(status: 201, body: '{"api_key":"short key\\n"}')
    assert_raises(Transcription::Error) { soniox.streaming_session }
  end

  test "soniox async models do not mint" do
    assert_raises(Transcription::Error) { soniox(model: "stt-async-v6").streaming_session }
    assert_not_requested :post, "https://api.soniox.com/v1/auth/temporary-api-key"
  end

  test "a bad language never reaches the provider" do
    assert_raises(Transcription::Error) { soniox.streaming_session(language: "en; drop") }
  end

  test "soniox batch uploads with the async model when a real-time model is selected" do
    stub_request(:post, "https://api.soniox.com/v1/files").to_return(status: 201, body: '{"id":"file_1"}')
    create = stub_request(:post, "https://api.soniox.com/v1/transcriptions")
      .with { |request| JSON.parse(request.body)["model"] == "stt-async-v6" }
      .to_return(status: 201, body: '{"id":"tr_1"}')
    stub_request(:get, "https://api.soniox.com/v1/transcriptions/tr_1")
      .to_return(status: 200, body: '{"status":"completed","audio_duration_ms":1000}')
    stub_request(:get, "https://api.soniox.com/v1/transcriptions/tr_1/transcript")
      .to_return(status: 200, body: '{"tokens":[{"text":"Hello"}]}')
    stub_request(:delete, /api\.soniox\.com/).to_return(status: 204)

    result = soniox.transcribe(StringIO.new("audio"), filename: "a.webm")
    assert_requested create
    assert_equal "Hello", result.text
    assert_equal "stt-rt-v6", result.model
  end

  test "deepgram grants a short-lived token for the listen socket" do
    stub = stub_request(:post, "https://api.deepgram.com/v1/auth/grant")
      .with(headers: { "Authorization" => "Token dg-account-key" }, body: { ttl_seconds: 60 }.to_json)
      .to_return(status: 200, body: JSON.generate(access_token: "eyJhbGciOi.payload.sig", expires_in: 30))

    session = deepgram.streaming_session(language: "en-US")
    assert_requested stub
    assert_equal [ "bearer", "eyJhbGciOi.payload.sig" ], session[:protocols]
    uri = URI.parse(session[:ws_url])
    assert_equal "wss", uri.scheme
    assert_equal "api.deepgram.com", uri.host
    assert_equal "/v1/listen", uri.path
    params = URI.decode_www_form(uri.query).to_h
    assert_equal({ "model" => "nova-3", "encoding" => "linear16", "sample_rate" => "16000", "channels" => "1",
                   "diarize" => "true", "smart_format" => "true", "punctuate" => "true",
                   "interim_results" => "true", "endpointing" => "300", "utterance_end_ms" => "1000",
                   "language" => "en-US" }, params)
    assert_operator Time.zone.parse(session[:expires_at]), :<=, 31.seconds.from_now
    assert_not_includes JSON.generate(session), "dg-account-key"
  end

  test "deepgram grant errors carry only the status" do
    stub_request(:post, "https://api.deepgram.com/v1/auth/grant")
      .to_return(status: 403, body: '{"err_msg":"dg-account-key lacks scope"}')
    error = assert_raises(Transcription::Error) { deepgram.streaming_session }
    assert_match(/HTTP 403/, error.message)
    assert_not_includes error.message, "dg-account-key"
  end

  test "the mock override redirects minting and sockets in development and test only" do
    with_env("OPENSCRIBE_STT_WS_OVERRIDE" => "http://127.0.0.1:3142") do
      stub_request(:post, "http://127.0.0.1:3142/soniox/v1/auth/temporary-api-key")
        .to_return(status: 201, body: '{"api_key":"snx_temp_mock1234"}')
      stub_request(:post, "http://127.0.0.1:3142/deepgram/v1/auth/grant")
        .to_return(status: 200, body: '{"access_token":"mock.jwt.token","expires_in":60}')
      assert_equal "ws://127.0.0.1:3142/soniox/transcribe-websocket", soniox.streaming_session[:ws_url]
      assert deepgram.streaming_session[:ws_url].start_with?("ws://127.0.0.1:3142/deepgram/v1/listen?")
      assert_includes Transcription::Streaming.websocket_origins, "ws://127.0.0.1:3142"

      begin
        original = Rails.env
        Rails.env = "production"
        assert_nil Transcription::Streaming.override
      ensure
        Rails.env = original
      end
    end
  end

  test "a malformed override is ignored" do
    with_env("OPENSCRIBE_STT_WS_OVERRIDE" => "javascript:alert(1)") do
      assert_nil Transcription::Streaming.override
      assert_equal %w[wss://stt-rt.soniox.com wss://api.deepgram.com], Transcription::Streaming.websocket_origins
    end
  end
end
