require "test_helper"

class VisitTest < ActiveSupport::TestCase
  test "a visit can start without a patient" do
    visit = Visit.create!(user: users(:one))
    assert_nil visit.patient
    assert_nil visit.patient_name
  end

  test "patient_name alone attaches an existing patient or creates one" do
    existing = Visit.create!(user: users(:one), patient_name: "  Alex   One ")
    assert_equal patients(:alex), existing.patient
    assert_equal "Alex One", existing.patient_name

    assert_difference -> { users(:one).patients.count }, 1 do
      created = Visit.create!(user: users(:one), patient_name: "Brand New")
      assert_equal "Brand New", created.patient.name
    end
  end

  test "patient_name mirrors the attached patient and clears on detach" do
    visit = Visit.create!(user: users(:one))
    visit.update!(patient: patients(:sam))
    assert_equal "Sam Two", visit.patient_name
    visit.update!(patient_id: nil)
    assert_nil visit.patient_name
  end

  test "renaming a patient updates its visits" do
    patients(:alex).update!(name: "Alex Renamed")
    assert_equal "Alex Renamed", visits(:one).reload.patient_name
  end

  test "cannot attach another user's patient" do
    visit = Visit.new(user: users(:one), patient: patients(:riley))
    assert_invalid visit
  end

  test "occurred_at defaults" do
    visit = Visit.create!(user: users(:one), patient_name: "A")
    assert visit.occurred_at.present?
  end

  test "note json contract validated" do
    visit = Visit.new(user: users(:one), patient_name: "A")
    visit.note = { "template" => "soap", "sections" => [{ "key" => "plan", "title" => "Plan" }] }
    assert_invalid visit
    visit.note = { "template" => "soap", "sections" => [{ "key" => "plan", "title" => "Plan", "markdown" => "Rest" }] }
    assert_valid visit
    assert_equal "Rest", visit.note_sections.first["markdown"]
  end

  test "status allowlist" do
    visit = Visit.new(patient_name: "A", status: "archived")
    assert_invalid visit
  end

  test "requires an owner" do
    assert_invalid Visit.new(patient_name: "A")
  end

  test "caps the transcript at 60,000 characters" do
    visit = Visit.new(user: users(:one), patient_name: "A", transcript: "a" * 60_000)
    assert_valid visit
    visit.transcript = "a" * 60_001
    assert_invalid visit
    assert_includes visit.errors[:transcript].first, "60,000"
  end

  def assert_invalid(record)
    assert_not record.valid?, "#{record.class} unexpectedly valid"
  end

  def assert_valid(record)
    assert record.valid?, "#{record.class} invalid: #{record.errors.full_messages}"
  end
end
