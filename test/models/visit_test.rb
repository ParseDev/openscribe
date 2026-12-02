require "test_helper"

class VisitTest < ActiveSupport::TestCase
  test "requires patient name" do
    assert_invalid Visit.new(patient_name: "")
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
