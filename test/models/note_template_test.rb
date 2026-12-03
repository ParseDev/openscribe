require "test_helper"

class NoteTemplateTest < ActiveSupport::TestCase
  setup { @user = users(:one) }

  def build(**attrs)
    @user.note_templates.new({ name: "Sports medicine",
                               sections: [ { title: "Injury", prompt: "Mechanism and onset." } ] }.merge(attrs))
  end

  test "derives unique snake_case keys from the titles" do
    template = build(sections: [ { title: "Plan" }, { title: "Plan" }, { title: "Return to Play!" },
                                { title: "Café notes" } ])
    assert template.save
    assert_equal %w[plan plan_2 return_to_play cafe_notes], template.sections.map { |s| s["key"] }
    assert_equal "custom:#{template.id}", template.key
  end

  test "requires a name and between 1 and 30 sections" do
    template = build(name: " ", sections: [])
    refute template.valid?
    errors = template.field_errors
    assert_equal "Give the template a name.", errors["name"]
    assert_equal "Add at least one section.", errors["sections"]

    template = build(sections: Array.new(31) { |i| { title: "Section #{i}" } })
    refute template.valid?
    assert_match(/at most 30/, template.field_errors["sections"])
  end

  test "reports inline errors per section and caps lengths" do
    template = build(sections: [ { title: "Ok" }, { title: "", prompt: "x" }, { title: "T", prompt: "y" * 2001 } ],
                     visit_prompt: "z" * 4001)
    refute template.valid?
    errors = template.field_errors
    assert_equal "Give this section a title.", errors["sections.1.title"]
    assert_match(/under 2000/, errors["sections.2.prompt"])
    assert_match(/under 4000/, errors["visit_prompt"])
  end

  test "ignores junk section entries and unknown fields" do
    template = build(sections: [ "nope", { title: "Assessment", prompt: "Dx", key: "evil key", extra: 1 } ])
    assert template.save
    assert_equal [ { "key" => "assessment", "title" => "Assessment", "prompt" => "Dx" } ], template.sections
  end

  test "id_from_key only accepts custom:<digits>" do
    assert_equal 12, NoteTemplate.id_from_key("custom:12")
    assert_nil NoteTemplate.id_from_key("custom:12 OR 1=1")
    assert_nil NoteTemplate.id_from_key("soap")
    assert_nil NoteTemplate.id_from_key(nil)
  end
end
