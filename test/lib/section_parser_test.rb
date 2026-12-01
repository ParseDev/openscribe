require "test_helper"

class SectionParserTest < ActiveSupport::TestCase
  def parse_in_chunks(markdown, chunk_size = 7)
    sections_started = []
    deltas = []
    parser = SectionParser.new(
      template_key: "soap",
      on_section: ->(key, title) { sections_started << [key, title] },
      on_delta: ->(key, text) { deltas << [key, text] }
    )
    markdown.scan(/.{1,#{chunk_size}}/m) { |piece| parser.push(piece) }
    [parser.finish, sections_started, deltas]
  end

  test "maps headings to template keys and streams deltas" do
    md = <<~MD
      ## Subjective
      Cough for 10 days.

      ## Objective
      - Lungs: wheeze

      ## Assessment
      Acute bronchitis.

      ## Plan
      - Albuterol PRN
    MD
    note, started, deltas = parse_in_chunks(md)

    assert_equal "soap", note["template"]
    assert_equal %w[subjective objective assessment plan], note["sections"].map { |s| s["key"] }
    assert_equal started.map { |k, _| k }, note["sections"].map { |s| s["key"] }
    assert_includes note["sections"][0]["markdown"], "Cough for 10 days."
    assert_includes note["sections"][1]["markdown"], "- Lungs: wheeze"
    assert deltas.size > 4, "expected incremental deltas"
    assert_equal "Cough for 10 days.", deltas.select { |key, _| key == "subjective" }.map(&:last).join.strip
  end

  test "emits prose fragments before the provider sends a newline" do
    deltas = []
    parser = SectionParser.new(template_key: "soap", on_delta: ->(key, text) { deltas << [key, text] })
    parser.push("## Subj")
    assert_empty deltas
    parser.push("ective\nCough")
    assert_equal [["subjective", "Cough"]], deltas
    parser.push(" improved")
    assert_equal ["subjective", " improved"], deltas.last
    assert_equal "Cough improved", parser.finish.dig("sections", 0, "markdown")
  end

  test "text before first heading goes to first section" do
    note, = parse_in_chunks("Preamble line\n## Plan\nRest\n")
    assert_equal "Preamble line", note["sections"][0]["markdown"]
    assert_equal "subjective", note["sections"][0]["key"]
  end

  test "unknown headings keep a slug key and original title" do
    note, = parse_in_chunks("## Interval History\nSome text\n")
    assert_equal "interval_history", note["sections"][0]["key"]
    assert_equal "Interval History", note["sections"][0]["title"]
  end

  test "heading variants resolve by title" do
    note, = parse_in_chunks("## THE PLAN\nRest\n## Plan\nMore\n")
    assert_equal ["plan"], note["sections"].map { |s| s["key"] }
    assert_match(/Rest\s+More/, note.dig("sections", 0, "markdown"))
  end
end
