# Visits and settings now belong to an account. Rows from the single shared
# workspace have no owner, so they are removed (demo data only).
class AddUserToVisitsAndSettings < ActiveRecord::Migration[8.1]
  def up
    execute "DELETE FROM visits"
    execute "DELETE FROM settings"

    add_reference :visits, :user, null: false, foreign_key: true, index: true
    add_index :visits, [:user_id, :occurred_at]

    add_reference :settings, :user, null: false, foreign_key: true, index: true
    remove_index :settings, :key, name: "index_settings_on_key"
    add_index :settings, [:user_id, :key], unique: true
    # Encrypted payloads are longer than the plaintext they wrap.
    change_column :settings, :value, :text
  end

  def down
    execute "DELETE FROM settings"
    change_column :settings, :value, :string
    remove_index :settings, [:user_id, :key]
    remove_reference :settings, :user, foreign_key: true, index: true
    add_index :settings, :key, unique: true, name: "index_settings_on_key"

    remove_index :visits, [:user_id, :occurred_at]
    remove_reference :visits, :user, foreign_key: true, index: true
  end
end
