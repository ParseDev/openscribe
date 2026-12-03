module Api
  # Final text from a live stream, appended to the visit transcript every few
  # seconds. Interim (not yet final) words stay in the browser.
  #
  # POST /api/visits/:visit_id/transcript_chunks { session_id, seq, text, continues? }
  #
  # seq starts at 1 for each stream session and grows by one per chunk. A
  # repeated seq (a retry whose answer was lost) is acknowledged without
  # appending again; a gap answers 409 with the seq the server expects, so the
  # browser resends in order. The first chunk of a session starts a new
  # paragraph unless continues is set (a reconnect in the middle of a
  # recording). The answer carries the saved transcript.
  class TranscriptChunksController < ApplicationController
    MAX_TEXT = 20_000
    # A chunk every ~3 seconds is 1,200 an hour; leave room for retries.
    CHUNKS_PER_HOUR = 3_000

    rate_limit to: CHUNKS_PER_HOUR, within: 1.hour, only: :create, name: "transcript_chunks",
               by: -> { Current.user.id }, store: rate_limit_store,
               with: -> { render_rate_limited_json }

    def create
      visit = Current.user.visits.find(params[:visit_id])
      session = Current.user.stream_sessions.find_by(id: params[:session_id], visit_id: visit.id)
      return render json: { error: "Stream session not found." }, status: :not_found unless session
      return render json: { error: "This stream session has ended." }, status: :gone unless session.accepts_chunks?

      seq = Integer(params[:seq].to_s, exception: false)
      return render json: { error: "seq must be a positive integer." }, status: :unprocessable_entity unless seq&.positive?

      text = clean(params[:text])
      return render json: { error: "Chunk too large." }, status: 413 if text.length > MAX_TEXT

      continues = ActiveModel::Type::Boolean.new.cast(params[:continues])
      status, body = append(visit, session, seq, text, continues: continues)
      render json: body, status: status
    end

    private

    # Keeps newlines and tabs, drops other control characters.
    def clean(value)
      value.to_s.encode("UTF-8", invalid: :replace, undef: :replace, replace: "")
           .gsub(/[^\P{Cc}\n\t]/, "").gsub(/\r\n?/, "\n")
    end

    def append(visit, session, seq, text, continues:)
      visit.with_lock do
        session.lock!
        expected = session.last_seq + 1
        next [ :ok, { seq: seq, duplicate: true, transcript: visit.transcript.to_s } ] if seq < expected
        next [ :conflict, { error: "Out of order chunk.", expected_seq: expected } ] if seq > expected

        if text.strip.present?
          visit.transcript = joined(visit.transcript.to_s, text, first: session.last_seq.zero? && !continues)
          unless visit.save
            next [ :unprocessable_entity, { error: visit.errors.full_messages.to_sentence } ]
          end
        end
        session.update!(last_seq: seq, last_activity_at: Time.current)
        [ :ok, { seq: seq, transcript: visit.transcript.to_s } ]
      end
    end

    # The first chunk of a session starts a new paragraph; later chunks
    # continue the same text, on a new line when the speaker changes.
    def joined(current, text, first:)
      return text.strip if current.strip.empty?
      return "#{current.rstrip}\n\n#{text.lstrip}" if first
      return "#{current.rstrip}\n#{text.lstrip}" if text.lstrip.match?(/\ASpeaker \d+:/) || text.start_with?("\n")

      "#{current.rstrip} #{text.lstrip}"
    end
  end
end
