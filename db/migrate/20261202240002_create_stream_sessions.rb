class CreateStreamSessions < ActiveRecord::Migration[8.1]
  def change
    create_table :stream_sessions do |t|
      t.references :user, null: false, foreign_key: true
      t.references :visit, null: false, foreign_key: true
      t.string :provider, null: false
      t.string :model, null: false
      t.datetime :expires_at
      t.integer :last_seq, null: false, default: 0
      t.datetime :last_activity_at
      t.float :reported_seconds
      t.float :metered_seconds
      t.datetime :finished_at
      t.timestamps
    end
    add_index :stream_sessions, %i[user_id finished_at]
  end
end
