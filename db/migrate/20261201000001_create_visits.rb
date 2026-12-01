class CreateVisits < ActiveRecord::Migration[8.1]
  def change
    create_table :visits do |t|
      t.string :patient_name, null: false
      t.string :provider_name
      t.string :specialty
      t.datetime :occurred_at
      t.string :status, null: false, default: "draft"
      t.text :transcript
      t.json :note
      t.string :model_used

      t.timestamps
    end
    add_index :visits, :occurred_at
  end
end
