require "test_helper"

class StreamSessionTest < ActiveSupport::TestCase
  setup do
    @session = users(:one).stream_sessions.create!(visit: visits(:one), provider: "soniox", model: "stt-rt-v6",
                                                   created_at: Time.zone.parse("2026-12-03 10:00:00"))
    @start = @session.created_at
  end

  test "meters the client report when it is under the wall clock" do
    assert_equal 42.5, @session.finish!(reported: 42.5, now: @start + 60)
  end

  test "clamps an over-report to the wall clock since minting" do
    assert_equal 60.0, @session.finish!(reported: 99_999, now: @start + 60)
  end

  test "negative, missing or non-finite reports" do
    assert_equal 0.0, @session.finish!(reported: -5, now: @start + 60)
    other = users(:one).stream_sessions.create!(visit: visits(:one), provider: "soniox", model: "stt-rt-v6",
                                                created_at: @start)
    assert_equal 30.0, other.finish!(reported: "NaN", now: @start + 30)
    third = users(:one).stream_sessions.create!(visit: visits(:one), provider: "soniox", model: "stt-rt-v6",
                                                created_at: @start)
    assert_equal 20.0, third.finish!(reported: nil, now: @start + 20)
  end

  test "never meters more than four hours" do
    assert_equal 4 * 3600.0, @session.finish!(reported: 10 * 3600, now: @start + (10 * 3600))
  end

  test "is metered once" do
    events = []
    callback = ->(event) { events << event.payload }
    ActiveSupport::Notifications.subscribed(callback, "openscribe.stt_usage") do
      @session.finish!(reported: 10, now: @start + 60)
      @session.finish!(reported: 50, now: @start + 120)
    end
    assert_equal 1, events.size
    assert_equal 10.0, @session.reload.metered_seconds
  end
end
