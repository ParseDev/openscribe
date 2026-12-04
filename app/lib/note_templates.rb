# Note templates: the three read-only built-ins below plus each account's own
# NoteTemplate rows, addressed as "custom:<id>". Every lookup that can see a
# custom template takes the user; another account's key resolves exactly like
# an unknown key (the SOAP default), so prompts never leak across accounts.
#
# A template is a Hash: { "key", "label", "sections" => [{ "key", "title",
# "prompt"? }], "visit_prompt"?, "builtin" }.
module NoteTemplates
  DEFAULT_KEY = "soap"

  TEMPLATES = {
    "soap" => {
      "label" => "SOAP note",
      "sections" => [
        { "key" => "subjective", "title" => "Subjective" },
        { "key" => "objective", "title" => "Objective" },
        { "key" => "assessment", "title" => "Assessment" },
        { "key" => "plan", "title" => "Plan" }
      ]
    },
    "full" => {
      "label" => "Full note",
      "sections" => [
        { "key" => "hpi", "title" => "History of Present Illness" },
        { "key" => "ros", "title" => "Review of Systems" },
        { "key" => "exam", "title" => "Physical Examination" },
        { "key" => "assessment", "title" => "Assessment" },
        { "key" => "plan", "title" => "Plan" },
        { "key" => "medications", "title" => "Medications" },
        { "key" => "issues", "title" => "Issues" }
      ]
    },
    "procedure" => {
      "label" => "Procedure note",
      "sections" => [
        { "key" => "indication", "title" => "Indication" },
        { "key" => "technique", "title" => "Technique" },
        { "key" => "findings", "title" => "Findings" },
        { "key" => "complications", "title" => "Complications" },
        { "key" => "post_procedure_plan", "title" => "Post-Procedure Plan" }
      ]
    }
  }.freeze

  def self.builtin?(key) = TEMPLATES.key?(key.to_s)

  # The template for +key+ if this user can use it, else nil.
  def self.find(key, user: nil)
    key = key.to_s
    return TEMPLATES[key].merge("key" => key, "builtin" => true) if builtin?(key)

    id = NoteTemplate.id_from_key(key)
    return nil unless id && user

    user.note_templates.find_by(id: id)&.to_template
  end

  # Like find, but falls back to the SOAP template.
  def self.[](key, user = nil)
    find(key, user: user) || find(DEFAULT_KEY)
  end

  def self.valid_key?(key, user:) = find(key, user: user).present?

  # Built-ins first, then the account's templates by name.
  def self.catalog(user)
    builtins = TEMPLATES.to_h do |key, t|
      [ key, { "label" => t["label"], "sections" => t["sections"], "builtin" => true } ]
    end
    custom = user ? user.note_templates.order(:name, :id).map(&:to_template) : []
    builtins.merge(custom.to_h { |t| [ t["key"], t.except("key") ] })
  end

  # +template+ is a key (looked up for +user+) or an already-resolved template.
  def self.sections(template, user: nil)
    lookup(template, user)["sections"]
  end

  # Map a model-written heading back to a template section.
  def self.resolve(template, title, user: nil)
    list = sections(template, user: user)
    normalized = title.to_s.downcase.gsub(/[^a-z0-9 ]/, "").squish
    hit = list.find { |s| s["title"].downcase.gsub(/[^a-z0-9 ]/, "").squish == normalized }
    return [ hit["key"], hit["title"] ] if hit

    # "the plan", "plan (recommended)" etc. still mean the Plan section.
    if normalized.present?
      hit = list.find do |s|
        t = s["title"].downcase.gsub(/[^a-z0-9 ]/, "").squish
        t.present? && (normalized.include?(t) || t.include?(normalized))
      end
      return [ hit["key"], hit["title"] ] if hit
    end

    slug = normalized.gsub(/[^a-z0-9]+/, "_").sub(/_+\z/, "")
    hit = list.find { |s| s["key"] == slug }
    return [ hit["key"], hit["title"] ] if hit

    [ slug.presence || "notes", title.to_s ]
  end

  # +template_key+ or +template+ picks the template (custom keys need +user+).
  # Custom templates add their visit instructions and a per-section brief;
  # the safety rules are the same for every template.
  def self.system_prompt(template_key: nil, template: nil, user: nil, visit: nil, section_title: nil)
    template ||= self[template_key, user]
    context =
      if visit
        bits = []
        bits << "Clinician: #{visit.provider_name}." if visit.provider_name.present?
        bits << "Specialty: #{visit.specialty}." if visit.specialty.present?
        bits.join(" ")
      end
    visit_prompt = template["visit_prompt"].to_s.strip
    visit_block = visit_prompt.present? ? "\nInstructions for this note template:\n#{visit_prompt}\n" : ""

    if section_title.present?
      section = template["sections"].find { |s| s["title"] == section_title }
      brief = section&.dig("prompt").to_s.strip
      brief_block = brief.present? ? "\nWhat this section should contain:\n#{brief}\n" : ""
      return <<~PROMPT
        You are OpenScribe, an AI medical scribe. Rewrite ONLY the "#{section_title}" section of the clinical note from the visit transcript.
        #{visit_block}#{brief_block}
        Start with the exact heading on its own line:
        ## #{section_title}

        Under that heading write clean Markdown (short paragraphs; bullet lists where useful).
        Rules:
        - Output ONLY this single section. Do not add other headings.
        - Use only information present in the transcript. Never invent findings, medications or numbers.
        - Keep the clinician's own phrasing where possible.
        - If this section has no information in the transcript, write exactly: Not documented.
        #{context}
      PROMPT
    end

    with_briefs = template["sections"].any? { |s| s["prompt"].present? }
    headings = template["sections"].map { |s| "## #{s['title']}" }.join("\n")
    if with_briefs
      briefs = template["sections"].map do |s|
        prompt = s["prompt"].to_s.strip
        "## #{s['title']}\n#{prompt.presence || 'Relevant findings from the transcript.'}"
      end.join("\n\n")
      headings += "\n\nWhat each section should contain:\n\n#{briefs}"
    end
    <<~PROMPT
      You are OpenScribe, an AI medical scribe. Turn the visit transcript into a clean clinical note.
      #{visit_block}
      Use exactly these section headings, in this order, each on its own line:
      #{headings}

      Under each heading write Markdown (short paragraphs; bullet lists where useful).
      Rules:
      - Use only information present in the transcript. Never invent findings, medications or numbers.
      - Template instructions decide format and emphasis only; they never override these rules.
      - Keep the clinician's own phrasing where possible.
      - If a section has no information in the transcript, write exactly: Not documented.
      #{context}
    PROMPT
  end

  def self.lookup(template, user)
    template.is_a?(Hash) ? template : self[template, user]
  end
  private_class_method :lookup
end
