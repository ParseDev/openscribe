class CreateNoteTemplates < ActiveRecord::Migration[8.1]
  def change
    create_table :note_templates do |t|
      t.references :user, null: false, foreign_key: true
      t.string :name, null: false
      t.string :description
      t.text :visit_prompt
      t.json :sections, null: false, default: []
      t.timestamps
    end
    add_index :note_templates, %i[user_id name]
  end
end
