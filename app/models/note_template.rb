# A note template an account wrote itself: instructions for the whole visit
# plus an ordered list of sections, each with its own instructions. Built-in
# templates live in NoteTemplates::TEMPLATES and are read-only; custom ones are
# addressed as "custom:<id>" everywhere a template key is accepted.
#
# sections is JSON: [{ "key" => "chief_complaint", "title" => "Chief Complaint",
# "prompt" => "What should this section contain?" }]. Keys are derived from the
# titles on save and are unique within the template.
class NoteTemplate < ApplicationRecord
  KEY_PREFIX = "custom:"
  MAX_PER_USER = 100
  MAX_SECTIONS = 30
  MAX_NAME = 80
  MAX_DESCRIPTION = 300
  MAX_VISIT_PROMPT = 4_000
  MAX_SECTION_TITLE = 80
  MAX_SECTION_PROMPT = 2_000

  belongs_to :user

  before_validation :normalize

  validates :name, presence: { message: "Give the template a name." },
                   length: { maximum: MAX_NAME, message: "Keep the name under #{MAX_NAME} characters." }
  validates :description, length: { maximum: MAX_DESCRIPTION,
                                    message: "Keep the description under #{MAX_DESCRIPTION} characters." }
  validates :visit_prompt, length: { maximum: MAX_VISIT_PROMPT,
                                     message: "Keep the visit instructions under #{MAX_VISIT_PROMPT} characters." }
  validate :sections_shape
  validate :per_user_limit, on: :create

  # "custom:12" -> 12; anything else -> nil.
  def self.id_from_key(key)
    match = key.to_s.match(/\A#{KEY_PREFIX}(\d{1,18})\z/o)
    match && match[1].to_i
  end

  # Lower-case snake_case slug used as a section key.
  def self.slug(title)
    slug = title.to_s.unicode_normalize(:nfkd).downcase.gsub(/[^a-z0-9]+/, "_").gsub(/\A_+|_+\z/, "")
    slug = slug[0, 40].sub(/_+\z/, "")
    slug.presence || "section"
  end

  # Unique keys for a list of titles, in order: "plan", "plan_2", ...
  def self.keys_for(titles)
    seen = Hash.new(0)
    titles.map do |title|
      base = slug(title)
      seen[base] += 1
      seen[base] == 1 ? base : "#{base}_#{seen[base]}"
    end
  end

  def key = "#{KEY_PREFIX}#{id}"

  # The same shape as a NoteTemplates::TEMPLATES entry, plus the prompts.
  def to_template
    {
      "key" => key,
      "label" => name,
      "description" => description,
      "visit_prompt" => visit_prompt,
      "sections" => sections.map { |s| s.slice("key", "title", "prompt") },
      "builtin" => false,
      "updated_at" => updated_at&.iso8601
    }
  end

  # Inline form errors: { "name" => "...", "sections.2.title" => "...", "sections" => "..." }.
  def field_errors
    errors.each_with_object({}) do |error, out|
      field = error.attribute.to_s
      out[field] ||= error.message
    end
  end

  private

  def normalize
    self.name = name.to_s.squish.presence
    self.description = description.to_s.strip.presence
    self.visit_prompt = visit_prompt.to_s.strip.presence
    list = sections.is_a?(Array) ? sections : []
    cleaned = list.filter_map do |section|
      section = section.to_h.stringify_keys if section.respond_to?(:to_h)
      next unless section.is_a?(Hash)

      { "title" => section["title"].to_s.squish, "prompt" => section["prompt"].to_s.strip }
    end
    keys = self.class.keys_for(cleaned.map { |s| s["title"] })
    self.sections = cleaned.each_with_index.map { |s, i| { "key" => keys[i] }.merge(s) }
  end

  def sections_shape
    if sections.empty?
      errors.add(:sections, "Add at least one section.")
    elsif sections.size > MAX_SECTIONS
      errors.add(:sections, "Use at most #{MAX_SECTIONS} sections.")
    end
    sections.each_with_index do |section, index|
      if section["title"].blank?
        errors.add(:"sections.#{index}.title", "Give this section a title.")
      elsif section["title"].length > MAX_SECTION_TITLE
        errors.add(:"sections.#{index}.title", "Keep section titles under #{MAX_SECTION_TITLE} characters.")
      end
      if section["prompt"].length > MAX_SECTION_PROMPT
        errors.add(:"sections.#{index}.prompt", "Keep section instructions under #{MAX_SECTION_PROMPT} characters.")
      end
    end
  end

  def per_user_limit
    return unless user && user.note_templates.count >= MAX_PER_USER

    errors.add(:base, "You can keep up to #{MAX_PER_USER} templates. Delete one first.")
  end
end
