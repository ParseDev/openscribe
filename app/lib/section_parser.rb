# Incrementally turns a streamed markdown note (sections delimited by "## Title"
# lines) into the JSON note contract:
#   { "template": ..., "sections": [{ "key": ..., "title": ..., "markdown": ... }] }
# Emits on_section(key, title) when a section starts and on_delta(key, text) for
# every line of content, so the SSE endpoint can stream straight through.
class SectionParser
  SECTION_HEADING = /\A##(?!#)\s+(.+?)\s*#*\s*\z/

  attr_reader :template_key

  def initialize(template_key:, on_section: nil, on_delta: nil)
    @template_key = template_key.to_s
    @on_section = on_section
    @on_delta = on_delta
    @entries = []
    @current = nil
    @buffer = +""
  end

  def push(text)
    @buffer << text.to_s
    while (idx = @buffer.index("\n"))
      handle_line(@buffer.slice!(0, idx + 1))
    end
  end

  def finish
    handle_line(@buffer) unless @buffer.strip.empty?
    @buffer = +""
    to_note
  end

  def to_note
    {
      "template" => @template_key,
      "sections" => @entries.map do |entry|
        { "key" => entry[:key], "title" => entry[:title], "markdown" => entry[:lines].join.strip }
      end
    }
  end

  private

  def handle_line(line)
    if (match = line.match(SECTION_HEADING))
      start_section(match[1])
    else
      @current ||= start_section(nil)
      @current[:lines] << line
      @on_delta&.call(@current[:key], line)
    end
  end

  def start_section(title)
    key, resolved_title =
      if title
        NoteTemplates.resolve(@template_key, title)
      else
        first = NoteTemplates.sections(@template_key).first
        [first["key"], first["title"]]
      end
    entry = { key: key, title: resolved_title, lines: [] }
    @entries << entry
    @current = entry
    @on_section&.call(key, resolved_title)
    entry
  end
end
