# One live (streaming) transcription session: the browser streams audio
# straight to the provider with a short-lived key and posts the finished text
# back here. The row tracks how much audio was already reported for metering.
class CreateLiveTranscriptions < ActiveRecord::Migration[8.1]
  def change
    create_table :live_transcriptions do |t|
      t.string :uuid, limit: 36, null: false, index: { unique: true }
      t.references :user, null: false, foreign_key: true
      t.references :visit, null: false, foreign_key: true
      t.string :provider, null: false
      t.string :model, null: false
      t.float :billed_seconds, null: false, default: 0
      t.timestamps
    end
  end
end
