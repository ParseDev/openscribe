require "test_helper"

class ApiTranscriptChunksTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    sign_in_as @user
    @visit = visits(:one)
    @visit.update!(transcript: "")
    @session = @user.stream_sessions.create!(visit: @visit, provider: "soniox", model: "stt-rt-v6")
  end

  def json = JSON.parse(response.body)

  def chunk(seq, text, visit: @visit, session: @session, **extra)
    post "/api/visits/#{visit.id}/transcript_chunks",
         params: { session_id: session.id, seq: seq, text: text, **extra }, as: :json
  end

  test "final text is appended in order" do
    chunk(1, "Speaker 1: How long has the cough lasted?")
    assert_response :success
    chunk(2, "About ten days.")
    chunk(3, "Speaker 2: Since the trip.")
    assert_equal "Speaker 1: How long has the cough lasted? About ten days.\nSpeaker 2: Since the trip.",
                 @visit.reload.transcript
    assert_equal 3, @session.reload.last_seq
    assert @session.last_activity_at
  end

  test "a new session starts a new paragraph" do
    @visit.update!(transcript: "Earlier recording.")
    chunk(1, "Speaker 1: Back again.")
    assert_equal "Earlier recording.\n\nSpeaker 1: Back again.", @visit.reload.transcript
    assert_equal @visit.transcript, json["transcript"]
  end

  test "a reconnect continues the same paragraph" do
    @visit.update!(transcript: "Speaker 1: Any allergies")
    chunk(1, " to medication?", continues: true)
    assert_equal "Speaker 1: Any allergies to medication?", @visit.reload.transcript
  end

  test "a repeated seq is acknowledged once and a gap asks for the missing chunk" do
    chunk(1, "First.")
    chunk(1, "First.")
    assert_response :success
    assert json["duplicate"]
    chunk(3, "Third.")
    assert_response :conflict
    assert_equal 2, json["expected_seq"]
    assert_equal "First.", @visit.reload.transcript
  end

  test "another account's visit or session is not found" do
    other_visit = visits(:other_user_visit)
    chunk(1, "Injected.", visit: other_visit)
    assert_response :not_found
    assert_not_includes other_visit.reload.transcript.to_s, "Injected."

    other_session = users(:two).stream_sessions.create!(visit: other_visit, provider: "soniox", model: "stt-rt-v6")
    chunk(1, "Injected.", session: other_session)
    assert_response :not_found

    another_visit = visits(:with_transcript)
    chunk(1, "Wrong visit.", visit: another_visit)
    assert_response :not_found
    assert_not_includes another_visit.reload.transcript.to_s, "Wrong visit."
  end

  test "size limits and bad input" do
    chunk(1, "a" * 20_001)
    assert_response 413
    chunk(0, "zero")
    assert_response :unprocessable_entity
    chunk("x", "nope")
    assert_response :unprocessable_entity

    @visit.update!(transcript: "b" * (Visit::MAX_TRANSCRIPT_LENGTH - 5))
    chunk(1, "this is too long")
    assert_response :unprocessable_entity
    assert_equal 0, @session.reload.last_seq
  end

  test "control characters are stripped" do
    chunk(1, "Fever\u0000 and\u0007 chills\r\nfor two days.")
    assert_equal "Fever and chills\nfor two days.", @visit.reload.transcript
  end

  test "late chunks are accepted briefly after the session ends, then refused" do
    @session.update!(finished_at: 30.seconds.ago)
    chunk(1, "Last words.")
    assert_response :success
    @session.update!(finished_at: 5.minutes.ago)
    chunk(2, "Too late.")
    assert_response :gone
    assert_equal "Last words.", @visit.reload.transcript
  end
end
