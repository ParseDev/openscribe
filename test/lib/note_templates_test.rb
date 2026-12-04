require "test_helper"

class NoteTemplatesTest < ActiveSupport::TestCase
  setup do
    @user = users(:one)
    @other = users(:two)
    @custom = @user.note_templates.create!(
      name: "Sports medicine", visit_prompt: "Concise, athlete-facing language.",
      sections: [ { title: "Injury", prompt: "Mechanism, onset and side." },
                 { title: "Return to Play", prompt: "Staged plan with dates." } ]
    )
  end

  test "built-ins resolve for anyone and keep their sections" do
    assert_equal "SOAP note", NoteTemplates["soap"]["label"]
    assert_equal %w[subjective objective assessment plan], NoteTemplates.sections("soap").map { |s| s["key"] }
    assert NoteTemplates["full", @other]["builtin"]
  end

  test "a custom template resolves only for its owner" do
    assert_equal "Sports medicine", NoteTemplates[@custom.key, @user]["label"]
    assert_nil NoteTemplates.find(@custom.key, user: @other)
    assert_nil NoteTemplates.find(@custom.key)
    # Another account (or no account) gets the SOAP default, never the prompts.
    assert_equal "soap", NoteTemplates[@custom.key, @other]["key"]
    refute_includes NoteTemplates.system_prompt(template_key: @custom.key, user: @other), "athlete-facing"
    refute NoteTemplates.valid_key?(@custom.key, user: @other)
    assert NoteTemplates.valid_key?(@custom.key, user: @user)
  end

  test "catalog lists built-ins then the owner's templates only" do
    @other.note_templates.create!(name: "Other's", sections: [ { title: "Secret" } ])
    keys = NoteTemplates.catalog(@user).keys
    assert_equal [ "soap", "full", "procedure", @custom.key ], keys
    assert_equal false, NoteTemplates.catalog(@user)[@custom.key]["builtin"]
  end

  test "resolve maps headings onto custom sections" do
    assert_equal %w[return_to_play Return\ to\ Play], NoteTemplates.resolve(@custom.key, "Return to play:", user: @user)
    assert_equal %w[injury Injury], NoteTemplates.resolve(NoteTemplates[@custom.key, @user], "The injury")
  end

  test "the full prompt carries the visit instructions and each section brief" do
    prompt = NoteTemplates.system_prompt(template_key: @custom.key, user: @user)
    assert_includes prompt, "Concise, athlete-facing language."
    assert_includes prompt, "## Injury\nMechanism, onset and side."
    assert_includes prompt, "## Return to Play\nStaged plan with dates."
    assert_includes prompt, "Not documented."
    assert_includes prompt, "Never invent findings"
  end

  test "section regeneration uses that section's brief" do
    prompt = NoteTemplates.system_prompt(template_key: @custom.key, user: @user, section_title: "Return to Play")
    assert_includes prompt, "Rewrite ONLY the \"Return to Play\" section"
    assert_includes prompt, "Staged plan with dates."
    refute_includes prompt, "Mechanism, onset"
    assert_includes prompt, "Not documented."
  end

  test "built-in prompts are unchanged by custom-template support" do
    prompt = NoteTemplates.system_prompt(template_key: "soap")
    refute_includes prompt, "What each section should contain"
    refute_includes prompt, "Instructions for this note template"
    assert_includes prompt, "## Subjective\n## Objective\n## Assessment\n## Plan"
  end
end
