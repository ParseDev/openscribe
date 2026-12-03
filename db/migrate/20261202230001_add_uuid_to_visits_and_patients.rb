# Visits and patients get a random UUID. It is the only identifier the API
# and the browser URLs expose (/visits/:uuid); integer primary keys stay
# internal for foreign keys and usage records.
class AddUuidToVisitsAndPatients < ActiveRecord::Migration[8.1]
  TABLES = %i[visits patients].freeze

  def up
    TABLES.each do |table|
      add_column table, :uuid, :string, limit: 36
      select_values("SELECT id FROM #{table}").each do |id|
        execute "UPDATE #{table} SET uuid = #{connection.quote(SecureRandom.uuid)} WHERE id = #{Integer(id)}"
      end
      change_column_null table, :uuid, false
      add_index table, :uuid, unique: true
    end
  end

  def down
    TABLES.each { |table| remove_column table, :uuid }
  end
end
