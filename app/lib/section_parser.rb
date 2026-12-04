# Incrementally turns a streamed markdown note (sections delimited by "## Title"
# lines) into the JSON note contract:
#   { "template": ..., "sections": [{ "key": ..., "title": ..., "markdown": ... }] }
class SectionParser
  SECTION_HEADING = /\A##[ \t]+(.+?)\s*#*\s*\z/
  POSSIBLE_HEADING = /\A(?:\#{0,2}|\#{2}[ \t].*)\z/

  attr_reader :template_key

  # +template+ is a resolved NoteTemplates hash (needed for custom templates);
  # without it the built-in for +template_key+ is used.
  def initialize(template_key: nil, template: nil, section: nil, on_section: nil, on_delta: nil)
    @template = template || NoteTemplates[template_key]
    @template_key = (template_key || @template["key"]).to_s
    @section = section
    @on_section = on_section
    @on_delta = on_delta
    @entries = []
    @current = nil
    @line_prefix = +""
  end

  def push(text)
    text.to_s.each_line do |part|
      if @line_prefix
        @line_prefix << part
        # Buffer only a possible section heading, so prose streams without waiting for a line break.
        next if @line_prefix.match?(POSSIBLE_HEADING) && heading_allowed?

        handle_line_start(@line_prefix)
      else
        append(part)
      end
      @line_prefix = part.end_with?("\n") ? +"" : nil
    end
  end

  def finish
    handle_line_start(@line_prefix) if @line_prefix.present?
    @line_prefix = nil
    to_note
  end

  def to_note
    {
      "template" => @template_key,
      "sections" => @entries.map do |entry|
        { "key" => entry[:key], "title" => entry[:title], "markdown" => entry[:markdown].strip }
      end
    }
  end

  private

  def heading_allowed?
    !@section || !@current
  end

  def handle_line_start(text)
    if heading_allowed? && (match = text.match(SECTION_HEADING))
      start_section(match[1])
    elsif @current.nil? && text.match?(/\A[ \t\r]*\n\z/)
      nil
    else
      append(text)
    end
  end

  def append(text)
    @current ||= start_section(nil)
    @current[:markdown] << text
    @on_delta&.call(@current[:key], text)
  end

  def start_section(title)
    key, resolved_title =
      if @section
        @section.values_at("key", "title")
      elsif title
        NoteTemplates.resolve(@template, title)
      else
        first = NoteTemplates.sections(@template).first
        [ first["key"], first["title"] ]
      end
    existing = @entries.find { |entry| entry[:key] == key }
    if existing
      @current = existing
      append("\n\n") if existing[:markdown].present?
      return existing
    end

    entry = { key: key, title: resolved_title, markdown: +"" }
    @entries << entry
    @current = entry
    @on_section&.call(key, resolved_title)
    entry
  end
end
