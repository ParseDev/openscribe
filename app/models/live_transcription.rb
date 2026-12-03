class LiveTranscription < ApplicationRecord
  include HasUuid

  # Audio the browser may report beyond the session's wall-clock age (network
  # and buffering slack).
  CLOCK_SLACK_SECONDS = 15

  belongs_to :user
  belongs_to :visit

  # Seconds of audio not yet reported for metering. The browser reports how
  # much audio the provider has finalized; it can never claim more than the
  # session has been open.
  def unbilled_seconds(audio_seconds, now: Time.current)
    claimed = [audio_seconds.to_f, (now - created_at) + CLOCK_SLACK_SECONDS].min
    [claimed - billed_seconds, 0].max.round(3)
  end
end
