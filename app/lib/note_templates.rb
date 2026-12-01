module NoteTemplates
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

  def self.[](key)
    TEMPLATES[key.to_s] || TEMPLATES["soap"]
  end

  def self.sections(key)
    self[key]["sections"]
  end

  # Map a model-written heading back to a template section.
  def self.resolve(key, title)
    normalized = title.to_s.downcase.gsub(/[^a-z0-9 ]/, "").strip
    hit = sections(key).find { |s| s["title"].downcase == normalized }
    return [hit["key"], hit["title"]] if hit

    # "the plan", "plan (recommended)" etc. still mean the Plan section.
    hit = sections(key).find do |s|
      t = s["title"].downcase
      normalized.include?(t) || t.include?(normalized)
    end
    return [hit["key"], hit["title"]] if hit

    slug = normalized.gsub(/[^a-z0-9]+/, "_").sub(/_+\z/, "")
    hit = sections(key).find { |s| s["key"] == slug }
    return [hit["key"], hit["title"]] if hit

    [slug.presence || "notes", title.to_s]
  end

  def self.system_prompt(template_key:, visit: nil, section_title: nil)
    context =
      if visit
        bits = []
        bits << "Clinician: #{visit.provider_name}." if visit.provider_name.present?
        bits << "Specialty: #{visit.specialty}." if visit.specialty.present?
        bits.join(" ")
      end

    if section_title.present?
      return <<~PROMPT
        You are OpenScribe, an AI medical scribe. Rewrite ONLY the "#{section_title}" section of the clinical note from the visit transcript.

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

    headings = sections(template_key).map { |s| "## #{s['title']}" }.join("\n")
    <<~PROMPT
      You are OpenScribe, an AI medical scribe. Turn the visit transcript into a clean clinical note.

      Use exactly these section headings, in this order, each on its own line:
      #{headings}

      Under each heading write Markdown (short paragraphs; bullet lists where useful).
      Rules:
      - Use only information present in the transcript. Never invent findings, medications or numbers.
      - Keep the clinician's own phrasing where possible.
      - If a section has no information in the transcript, write exactly: Not documented.
      #{context}
    PROMPT
  end
end
