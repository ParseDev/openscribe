# This file is auto-generated from the current state of the database. Instead
# of editing this file, please use the migrations feature of Active Record to
# incrementally modify your database, and then regenerate this schema definition.
#
# This file is the source Rails uses to define your schema when running `bin/rails
# db:schema:load`. When creating a new database, `bin/rails db:schema:load` tends to
# be faster and is potentially less error prone than running all of your
# migrations from scratch. Old migrations may fail to apply correctly if those
# migrations use external dependencies or application code.
#
# It's strongly recommended that you check this file into your version control system.

ActiveRecord::Schema[8.1].define(version: 2026_12_02_240002) do
  create_table "note_templates", force: :cascade do |t|
    t.integer "user_id", null: false
    t.string "name", null: false
    t.string "description"
    t.text "visit_prompt"
    t.json "sections", default: [], null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "name"], name: "index_note_templates_on_user_id_and_name"
    t.index ["user_id"], name: "index_note_templates_on_user_id"
  end

  create_table "patients", force: :cascade do |t|
    t.integer "user_id", null: false
    t.string "name", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "name"], name: "index_patients_on_user_id_and_name"
    t.index ["user_id"], name: "index_patients_on_user_id"
  end

  create_table "sessions", force: :cascade do |t|
    t.integer "user_id", null: false
    t.string "ip_address"
    t.string "user_agent"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id"], name: "index_sessions_on_user_id"
  end

  create_table "settings", force: :cascade do |t|
    t.string "key", null: false
    t.text "value"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id", null: false
    t.index ["user_id", "key"], name: "index_settings_on_user_id_and_key", unique: true
    t.index ["user_id"], name: "index_settings_on_user_id"
  end

  create_table "stream_sessions", force: :cascade do |t|
    t.integer "user_id", null: false
    t.integer "visit_id", null: false
    t.string "provider", null: false
    t.string "model", null: false
    t.datetime "expires_at"
    t.integer "last_seq", default: 0, null: false
    t.datetime "last_activity_at"
    t.float "reported_seconds"
    t.float "metered_seconds"
    t.datetime "finished_at"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["user_id", "finished_at"], name: "index_stream_sessions_on_user_id_and_finished_at"
    t.index ["user_id"], name: "index_stream_sessions_on_user_id"
    t.index ["visit_id"], name: "index_stream_sessions_on_visit_id"
  end

  create_table "users", force: :cascade do |t|
    t.string "email_address", null: false
    t.string "password_digest", null: false
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.index ["email_address"], name: "index_users_on_email_address", unique: true
  end

  create_table "visits", force: :cascade do |t|
    t.string "patient_name"
    t.string "provider_name"
    t.string "specialty"
    t.datetime "occurred_at"
    t.string "status", default: "draft", null: false
    t.text "transcript"
    t.json "note"
    t.string "model_used"
    t.datetime "created_at", null: false
    t.datetime "updated_at", null: false
    t.integer "user_id", null: false
    t.integer "patient_id"
    t.index ["occurred_at"], name: "index_visits_on_occurred_at"
    t.index ["patient_id"], name: "index_visits_on_patient_id"
    t.index ["user_id", "occurred_at"], name: "index_visits_on_user_id_and_occurred_at"
    t.index ["user_id"], name: "index_visits_on_user_id"
  end

  add_foreign_key "note_templates", "users"
  add_foreign_key "patients", "users"
  add_foreign_key "sessions", "users"
  add_foreign_key "settings", "users"
  add_foreign_key "stream_sessions", "users"
  add_foreign_key "stream_sessions", "visits"
  add_foreign_key "visits", "patients"
  add_foreign_key "visits", "users"
end
