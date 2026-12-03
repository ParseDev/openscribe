# One live speech-to-text connection: minted by POST
# /api/transcriptions/stream_session, fed final text through
# /api/visits/:id/transcript_chunks, and closed (and metered) when the browser
# reports how many seconds it streamed. See Transcription for the metering rule.
class StreamSession < ApplicationRecord
  MAX_SECONDS = 4.hours.to_i
  # A session with no activity for this long is closed by the next mint.
  STALE_AFTER = 10.minutes
  # Final chunks may still arrive shortly after the session was reported.
  LATE_CHUNK_GRACE = 2.minutes

  belongs_to :user
  belongs_to :visit

  scope :open, -> { where(finished_at: nil) }

  # Closes this user's abandoned sessions (tab closed, network lost), metered
  # only up to the last transcript chunk the server received.
  def self.finish_stale!(user, now: Time.current)
    user.stream_sessions.open.where(created_at: ...(now - STALE_AFTER)).find_each do |session|
      last = session.last_activity_at || session.created_at
      next if last > now - STALE_AFTER

      session.finish!(reported: last - session.created_at, now: now, reported_by_client: false)
    end
  end

  def accepts_chunks?(now: Time.current)
    finished_at.nil? || finished_at > now - LATE_CHUNK_GRACE
  end

  # Meters min(client-reported seconds, wall-clock seconds since the session
  # was minted) once, and publishes the openscribe.stt_usage event. Later
  # reports return the first result.
  def finish!(reported:, now: Time.current, reported_by_client: true)
    with_lock do
      unless finished_at
        wall = (now - created_at).to_f.clamp(0, MAX_SECONDS)
        client = self.class.seconds_from(reported)
        seconds = [ (client || wall).clamp(0, MAX_SECONDS), wall ].min.round(3)
        update!(reported_seconds: (client if reported_by_client), metered_seconds: seconds, finished_at: now)
        publish_usage(seconds)
      end
    end
    metered_seconds
  end

  # A finite number of seconds, or nil.
  def self.seconds_from(value)
    number = Float(value)
    number.finite? ? number : nil
  rescue ArgumentError, TypeError
    nil
  end

  private

  def publish_usage(seconds)
    ActiveSupport::Notifications.instrument(
      Transcription::USAGE_EVENT,
      visit_id: visit_id, user_id: user_id, provider: provider, model: model,
      duration_seconds: seconds, streaming: true
    )
  rescue StandardError => e
    Rails.logger.warn("OpenScribe usage notification failed: #{e.class}")
  end
end
