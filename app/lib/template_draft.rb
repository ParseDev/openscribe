# Asks the account's note model to draft a note template from a plain
# description (and optionally an example note), then validates and repairs the
# answer into { "name", "visit_prompt", "sections" => [{ "title", "prompt" }] }.
# Nothing is saved: the draft opens in the template editor.
#
# The request goes through LlmGateway.from_settings, so the ProviderResolver
# hooks and the openscribe.llm_usage event apply (operation: "template_draft").
class TemplateDraft
  class Error < ProviderError; end

  MAX_DESCRIPTION = 4_000
  MAX_EXAMPLE = 12_000

  SYSTEM_PROMPT = <<~PROMPT.freeze
    You design clinical note templates for OpenScribe, an AI medical scribe.
    A template has a name, instructions for the whole visit note, and an ordered list of sections.
    Each section has a short title and a brief that says what the section should contain.
    The scribe later fills the template from a visit transcript, so briefs describe what to extract and how to format it.
    They must never ask the scribe to invent findings; missing information is written as "Not documented.".

    Reply with ONLY a JSON object, no Markdown fences, in exactly this shape:
    {"name": "...", "visit_prompt": "...", "sections": [{"title": "...", "prompt": "..."}]}

    Rules:
    - 3 to 12 sections unless the request clearly needs more (never more than #{NoteTemplate::MAX_SECTIONS}).
    - Titles are short headings (1 to 5 words), with no numbering or "#" characters.
    - Each prompt is 1 to 3 sentences.
    - visit_prompt covers tone, length and anything that applies to every section.
    - If an example note is given, mirror its sections, order and style, but never copy patient details from it.
  PROMPT

  def self.generate(user:, description:, example: nil, gateway: nil)
    new(user: user, description: description, example: example, gateway: gateway).generate
  end

  def initialize(user:, description:, example:, gateway: nil)
    @user = user
    @description = description.to_s.strip
    @example = example.to_s.strip
    @gateway = gateway
  end

  def generate
    raise Error, "Describe the note you want." if @description.empty?
    raise Error, "Keep the description under #{MAX_DESCRIPTION} characters." if @description.length > MAX_DESCRIPTION
    raise Error, "Keep the example note under #{MAX_EXAMPLE} characters." if @example.length > MAX_EXAMPLE

    gateway = @gateway || LlmGateway.from_settings(@user)
    text = gateway.stream_chat(system: SYSTEM_PROMPT, user: request_text, temperature: 0.3, max_tokens: 3000,
                               operation: "template_draft")
    self.class.repair(text)
  end

  # Parses and repairs the model's answer. Raises Error when nothing usable
  # comes back.
  def self.repair(text)
    data = parse(text)
    raise Error, "The model did not return a usable template. Try again or build it manually." unless data

    raw_sections = data["sections"]
    raw_sections = raw_sections.values if raw_sections.is_a?(Hash)
    sections = Array(raw_sections).filter_map do |section|
      section = { "title" => section } if section.is_a?(String)
      next unless section.is_a?(Hash)

      title = section["title"] || section["heading"] || section["name"]
      title = title.to_s.gsub(/\A[#\s\d.)-]+/, "").squish.truncate(NoteTemplate::MAX_SECTION_TITLE, omission: "")
      next if title.empty?

      prompt = (section["prompt"] || section["instructions"] || section["description"]).to_s.strip
      { "title" => title, "prompt" => prompt.truncate(NoteTemplate::MAX_SECTION_PROMPT, omission: "") }
    end
    sections = sections.uniq { |s| s["title"].downcase }.first(NoteTemplate::MAX_SECTIONS)
    raise Error, "The model did not return any sections. Try again or build it manually." if sections.empty?

    name = data["name"].to_s.squish.truncate(NoteTemplate::MAX_NAME, omission: "").presence || "New template"
    visit_prompt = (data["visit_prompt"] || data["instructions"]).to_s.strip
    { "name" => name, "visit_prompt" => visit_prompt.truncate(NoteTemplate::MAX_VISIT_PROMPT, omission: ""),
      "sections" => sections }
  end

  def self.parse(text)
    body = text.to_s.strip.sub(/\A```(?:json)?\s*/i, "").sub(/\s*```\z/, "")
    candidates = [ body ]
    first = body.index("{")
    last = body.rindex("}")
    candidates << body[first..last] if first && last && last > first
    candidates.each do |candidate|
      parsed = JSON.parse(candidate)
      return parsed if parsed.is_a?(Hash)
    rescue JSON::ParserError
      next
    end
    nil
  end

  private

  def request_text
    parts = [ "Describe the note template I want:\n#{@description}" ]
    parts << "Example note to mirror (structure and style only):\n#{@example}" if @example.present?
    parts.join("\n\n")
  end
end
