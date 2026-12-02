require "test_helper"

class TranscriptionTest < ActiveSupport::TestCase
  def audio(bytes = "fake-audio-bytes")
    file = Tempfile.new(["audio", ".webm"])
    file.binmode
    file.write(bytes)
    file.close
    @files = (@files || []) << file
    file.path
  end

  teardown { Array(@files).each(&:unlink) }

  def capture_usage(&block)
    events = []
    callback = ->(event) { events << event.payload }
    ActiveSupport::Notifications.subscribed(callback, "openscribe.stt_usage", &block)
    events
  end

  # ---- OpenAI / Whisper-compatible ----------------------------------------

  test "openai whisper posts multipart with the model and returns text and duration" do
    stub = stub_request(:post, "https://api.openai.com/v1/audio/transcriptions")
      .with(headers: { "Authorization" => "Bearer sk-test" }) { |request|
        request.body.include?("whisper-1") && request.body.include?("verbose_json") &&
          request.body.include?("fake-audio-bytes") && request.body.include?('filename="rec.webm"')
      }
      .to_return(status: 200, body: '{"text":"Doctor greets patient.","duration":12.5}')
    adapter = Transcription.build(provider: "openai", api_key: "sk-test", user_id: 3)

    result = nil
    events = capture_usage { result = adapter.transcribe(audio, filename: "rec.webm") }
    assert_requested stub
    assert_equal "Doctor greets patient.", result.text
    assert_equal 12.5, result.duration_seconds
    assert_equal "openai", result.provider
    assert_equal "whisper-1", result.model
    assert_equal [{ user_id: 3, provider: "openai", model: "whisper-1", duration_seconds: 12.5 }], events
  end

  test "gpt-4o transcribe models ask for json and read the usage seconds" do
    stub_request(:post, "https://api.openai.com/v1/audio/transcriptions")
      .with { |request| request.body.include?("gpt-4o-transcribe") && !request.body.include?("verbose_json") }
      .to_return(status: 200, body: '{"text":"Hello.","usage":{"type":"duration","seconds":4}}')
    result = Transcription.build(provider: "openai", api_key: "k", model: "gpt-4o-transcribe")
                          .transcribe(StringIO.new("abc"), filename: "a.webm")
    assert_equal "Hello.", result.text
    assert_equal 4.0, result.duration_seconds
  end

  test "the diarize model labels speakers" do
    body = {
      text: "How are you? Not great.",
      segments: [
        { speaker: "A", text: "How are you?", start: 0.0, end: 1.2 },
        { speaker: "B", text: "Not great.", start: 1.4, end: 2.9 },
        { speaker: "B", text: "My chest hurts.", start: 3.0, end: 4.5 }
      ]
    }
    stub_request(:post, "https://api.openai.com/v1/audio/transcriptions")
      .with { |request| request.body.include?("diarized_json") }
      .to_return(status: 200, body: JSON.generate(body))
    result = Transcription.build(provider: "openai", api_key: "k", model: "gpt-4o-transcribe-diarize")
                          .transcribe(audio)
    assert_equal "Speaker 1: How are you?\nSpeaker 2: Not great. My chest hurts.", result.text
    assert_equal 4.5, result.duration_seconds
  end

  test "an OpenAI-compatible endpoint uses its base URL, model and language" do
    stub = stub_request(:post, "https://api.groq.com/openai/v1/audio/transcriptions")
      .with(headers: { "Authorization" => "Bearer gsk_test" }) { |request|
        request.body.include?("whisper-large-v3-turbo") && request.body.include?("name=\"language\"")
      }
      .to_return(status: 200, body: '{"text":"Bonjour.","duration":1.0}')
    adapter = Transcription.build(provider: "openai_compatible", api_key: "gsk_test", model: "whisper-large-v3-turbo",
                                  base_url: "https://api.groq.com/openai/v1/")
    assert_equal "Bonjour.", adapter.transcribe(audio, language: "fr-CA").text
    assert_requested stub
  end

  test "a local whisper server needs no key" do
    stub_request(:post, "http://127.0.0.1:8080/v1/audio/transcriptions")
      .with { |request| !request.headers.key?("Authorization") }
      .to_return(status: 200, body: '{"text":"local"}')
    adapter = Transcription.build(provider: "openai_compatible", base_url: "http://127.0.0.1:8080/v1")
    assert_equal "local", adapter.transcribe(audio).text
  end

  test "http errors never expose the upstream body" do
    stub_request(:post, "https://api.openai.com/v1/audio/transcriptions")
      .to_return(status: 401, body: '{"error":"bad key sk-secret"}')
    error = assert_raises(Transcription::Error) { Transcription.build(provider: "openai", api_key: "sk-secret").transcribe(audio) }
    assert_match(/HTTP 401/, error.message)
    refute_includes error.message, "sk-secret"
  end

  test "network failures become provider errors" do
    stub_request(:post, "https://api.openai.com/v1/audio/transcriptions").to_raise(Errno::ECONNREFUSED)
    error = assert_raises(Transcription::Error) { Transcription.build(provider: "openai", api_key: "k").transcribe(audio) }
    assert_match(/Could not reach api.openai.com:443/, error.message)
  end

  test "validation" do
    assert_raises(Transcription::Error) { Transcription.build(provider: "openai") }
    assert_raises(Transcription::Error) { Transcription.build(provider: "deepgram", api_key: "") }
    assert_raises(Transcription::Error) { Transcription.build(provider: "openai_compatible") }
    assert_raises(Transcription::Error) { Transcription.build(provider: "nope", api_key: "k") }
    assert_raises(Transcription::Error) { Transcription.build(provider: "soniox", api_key: "k", model: "bad model") }
    assert_raises(Transcription::Error) { Transcription.build(provider: "openai", api_key: "k").transcribe(audio, language: "english please") }
    assert_raises(Transcription::Error) { Transcription.build(provider: "openai", api_key: "k").transcribe(audio("")) }
  end

  # ---- Deepgram -----------------------------------------------------------

  test "deepgram sends raw audio with token auth and labels speakers" do
    body = {
      metadata: { duration: 7.25 },
      results: { channels: [{ alternatives: [{
        transcript: "what brings you in my knee hurts",
        words: [
          { word: "what", punctuated_word: "What", speaker: 0 },
          { word: "brings", punctuated_word: "brings", speaker: 0 },
          { word: "you", punctuated_word: "you", speaker: 0 },
          { word: "in", punctuated_word: "in?", speaker: 0 },
          { word: "my", punctuated_word: "My", speaker: 1 },
          { word: "knee", punctuated_word: "knee", speaker: 1 },
          { word: "hurts", punctuated_word: "hurts.", speaker: 1 }
        ]
      }] }] }
    }
    stub = stub_request(:post, "https://api.deepgram.com/v1/listen")
      .with(query: { model: "nova-3", smart_format: "true", diarize: "true", punctuate: "true", language: "en" },
            headers: { "Authorization" => "Token dg-test", "Content-Type" => "audio/webm" },
            body: "fake-audio-bytes")
      .to_return(status: 200, body: JSON.generate(body))

    result = Transcription.build(provider: "deepgram", api_key: "dg-test").transcribe(audio, filename: "x.webm", language: "en")
    assert_requested stub
    assert_equal "Speaker 1: What brings you in?\nSpeaker 2: My knee hurts.", result.text
    assert_equal 7.25, result.duration_seconds
    assert_equal "nova-3", result.model
  end

  test "deepgram with one speaker returns plain text" do
    body = { metadata: { duration: 2 }, results: { channels: [{ alternatives: [{
      transcript: "Take one tablet daily.",
      words: [{ word: "take", punctuated_word: "Take", speaker: 0 }, { word: "daily", punctuated_word: "daily.", speaker: 0 }]
    }] }] } }
    stub_request(:post, /api\.deepgram\.com/).to_return(status: 200, body: JSON.generate(body))
    assert_equal "Take daily.", Transcription.build(provider: "deepgram", api_key: "k").transcribe(audio).text
  end

  # ---- Soniox -------------------------------------------------------------

  test "soniox uploads, transcribes, polls, renders speakers and deletes everything" do
    auth = { "Authorization" => "Bearer soniox-test" }
    upload = stub_request(:post, "https://api.soniox.com/v1/files").with(headers: auth) { |request|
      request.body.include?("fake-audio-bytes") && request.body.include?('filename="rec.webm"')
    }.to_return(status: 201, body: '{"id":"file_1"}')
    create = stub_request(:post, "https://api.soniox.com/v1/transcriptions").with(headers: auth) { |request|
      body = JSON.parse(request.body)
      body == { "model" => "stt-async-v6", "file_id" => "file_1", "enable_speaker_diarization" => true,
                "language_hints" => ["en"] }
    }.to_return(status: 201, body: '{"id":"tr_1","status":"queued"}')
    status = stub_request(:get, "https://api.soniox.com/v1/transcriptions/tr_1").with(headers: auth)
      .to_return({ status: 200, body: '{"id":"tr_1","status":"processing"}' },
                 { status: 200, body: '{"id":"tr_1","status":"completed","audio_duration_ms":4200}' })
    tokens = [
      { text: "Any", speaker: "1" }, { text: " allergies", speaker: "1" }, { text: "?", speaker: "1" },
      { text: " Penicillin", speaker: "2" }, { text: ".", speaker: "2" }
    ]
    transcript = stub_request(:get, "https://api.soniox.com/v1/transcriptions/tr_1/transcript").with(headers: auth)
      .to_return(status: 200, body: JSON.generate(id: "tr_1", text: "Any allergies? Penicillin.", tokens: tokens))
    delete_transcription = stub_request(:delete, "https://api.soniox.com/v1/transcriptions/tr_1").to_return(status: 204)
    delete_file = stub_request(:delete, "https://api.soniox.com/v1/files/file_1").to_return(status: 204)

    adapter = Transcription.build(provider: "soniox", api_key: "soniox-test", poll_interval: 0)
    result = adapter.transcribe(audio, filename: "rec.webm", language: "en-US")

    assert_equal "Speaker 1: Any allergies?\nSpeaker 2: Penicillin.", result.text
    assert_equal 4.2, result.duration_seconds
    assert_equal "stt-async-v6", result.model
    [upload, create, transcript, delete_transcription, delete_file].each { |stub| assert_requested stub }
    assert_requested status, times: 2
  end

  test "soniox cleans up the file when the transcription fails" do
    stub_request(:post, "https://api.soniox.com/v1/files").to_return(status: 201, body: '{"id":"file_9"}')
    stub_request(:post, "https://api.soniox.com/v1/transcriptions").to_return(status: 201, body: '{"id":"tr_9"}')
    stub_request(:get, "https://api.soniox.com/v1/transcriptions/tr_9")
      .to_return(status: 200, body: '{"status":"error","error_message":"audio sk-leak"}')
    delete_transcription = stub_request(:delete, "https://api.soniox.com/v1/transcriptions/tr_9").to_return(status: 204)
    delete_file = stub_request(:delete, "https://api.soniox.com/v1/files/file_9").to_return(status: 204)

    error = assert_raises(Transcription::Error) do
      Transcription.build(provider: "soniox", api_key: "k", poll_interval: 0).transcribe(audio)
    end
    refute_includes error.message, "sk-leak"
    assert_requested delete_transcription
    assert_requested delete_file
  end

  test "soniox gives up after the poll timeout" do
    stub_request(:post, "https://api.soniox.com/v1/files").to_return(status: 201, body: '{"id":"f"}')
    stub_request(:post, "https://api.soniox.com/v1/transcriptions").to_return(status: 201, body: '{"id":"t"}')
    stub_request(:get, "https://api.soniox.com/v1/transcriptions/t").to_return(status: 200, body: '{"status":"queued"}')
    stub_request(:delete, %r{api\.soniox\.com/v1/}).to_return(status: 204)
    error = assert_raises(Transcription::Error) do
      Transcription.build(provider: "soniox", api_key: "k", poll_interval: 0, poll_timeout: 0).transcribe(audio)
    end
    assert_match(/did not finish in time/, error.message)
  end

  # ---- AssemblyAI ---------------------------------------------------------

  test "assemblyai uploads, polls, labels utterances and deletes the transcript" do
    auth = { "Authorization" => "aai-test" }
    stub_request(:post, "https://api.assemblyai.com/v2/upload").with(headers: auth, body: "fake-audio-bytes")
      .to_return(status: 200, body: '{"upload_url":"https://cdn.assemblyai.com/upload/abc"}')
    create = stub_request(:post, "https://api.assemblyai.com/v2/transcript").with(headers: auth) { |request|
      JSON.parse(request.body) == { "audio_url" => "https://cdn.assemblyai.com/upload/abc",
                                    "speech_models" => ["assemblyai-stt-3-7"], "speaker_labels" => true }
    }.to_return(status: 200, body: '{"id":"t1","status":"queued"}')
    done = { id: "t1", status: "completed", text: "Hi. Hello.", audio_duration: 3,
             utterances: [{ speaker: "A", text: "Hi." }, { speaker: "B", text: "Hello." }] }
    stub_request(:get, "https://api.assemblyai.com/v2/transcript/t1")
      .to_return({ status: 200, body: '{"status":"processing"}' }, { status: 200, body: JSON.generate(done) })
    delete = stub_request(:delete, "https://api.assemblyai.com/v2/transcript/t1").to_return(status: 200, body: "{}")

    result = Transcription.build(provider: "assemblyai", api_key: "aai-test", poll_interval: 0).transcribe(audio)
    assert_equal "Speaker 1: Hi.\nSpeaker 2: Hello.", result.text
    assert_equal 3.0, result.duration_seconds
    assert_requested create
    assert_requested delete
  end

  # ---- Settings resolution ------------------------------------------------

  test "from_settings reuses the OpenAI chat key when no speech-to-text key is stored" do
    user = users(:one)
    Setting.put(user, "llm.provider", "openai")
    Setting.put(user, "llm.api_key", "sk-shared")
    adapter = Transcription.from_settings(user)
    assert_equal "openai", adapter.provider
    stub = stub_request(:post, "https://api.openai.com/v1/audio/transcriptions")
      .with(headers: { "Authorization" => "Bearer sk-shared" })
      .to_return(status: 200, body: '{"text":"ok"}')
    adapter.transcribe(audio)
    assert_requested stub
  end

  test "from_settings uses the stored speech-to-text provider, model and key" do
    user = users(:one)
    Setting.put(user, "llm.provider", "anthropic")
    Setting.put(user, "llm.api_key", "sk-ant")
    Setting.put(user, "stt.provider", "deepgram")
    Setting.put(user, "stt.api_key", "dg-own")
    Setting.put(user, "stt.model", "nova-3-medical")
    adapter = Transcription.from_settings(user)
    assert_instance_of Transcription::Deepgram, adapter
    assert_equal "nova-3-medical", adapter.model
  end

  test "a legacy openai_compatible chat setup keeps transcribing through the same endpoint" do
    user = users(:one)
    Setting.put(user, "llm.provider", "openai_compatible")
    Setting.put(user, "llm.base_url", "https://api.groq.com/openai/v1")
    Setting.put(user, "llm.api_key", "gsk_legacy")
    Setting.put(user, "llm.transcription_model", "whisper-large-v3")
    adapter = Transcription.from_settings(user)
    assert_equal "openai_compatible", adapter.provider
    assert_equal "whisper-large-v3", adapter.model
    assert_equal "https://api.groq.com/openai/v1", adapter.base_url
  end
end
