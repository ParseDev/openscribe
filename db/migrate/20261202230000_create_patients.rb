# Patients become their own records so a visit can start without one and be
# attached to an existing or new patient later. visits.patient_name stays as a
# cached display name (search, sidebar, exports) kept in sync by the models.
class CreatePatients < ActiveRecord::Migration[8.1]
  def up
    create_table :patients do |t|
      t.references :user, null: false, foreign_key: true
      t.string :name, null: false
      t.timestamps
    end
    add_index :patients, [:user_id, :name]

    add_reference :visits, :patient, null: true, foreign_key: true, index: true
    change_column_null :visits, :patient_name, true

    # One patient per distinct (user, name) among existing visits.
    execute <<~SQL
      INSERT INTO patients (user_id, name, created_at, updated_at)
      SELECT user_id, patient_name, MIN(created_at), MAX(updated_at)
      FROM visits
      WHERE patient_name IS NOT NULL AND patient_name <> ''
      GROUP BY user_id, patient_name
    SQL
    execute <<~SQL
      UPDATE visits SET patient_id = (
        SELECT patients.id FROM patients
        WHERE patients.user_id = visits.user_id AND patients.name = visits.patient_name
      )
      WHERE patient_name IS NOT NULL AND patient_name <> ''
    SQL
  end

  def down
    execute "UPDATE visits SET patient_name = 'Unnamed patient' WHERE patient_name IS NULL OR patient_name = ''"
    change_column_null :visits, :patient_name, false
    remove_reference :visits, :patient, foreign_key: true, index: true
    drop_table :patients
  end
end
