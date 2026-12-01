class Visit < ApplicationRecord
  STATUSES = %w[draft in_review done].freeze

  before_validation { self.occurred_at ||= Time.current }

  validates :patient_name, presence: true
  validates :status, inclusion: { in: STATUSES }
  validate :note_shape

  def note_sections
    Array(note.is_a?(Hash) ? note["sections"] : nil)
  end

  private

  def note_shape
    return if note.nil?
    unless note.is_a?(Hash)
      errors.add(:note, "must be an object")
      return
    end
    errors.add(:note, "needs a sections array") unless note["sections"].is_a?(Array)
    Array(note["sections"]).each do |section|
      unless section.is_a?(Hash) && section["key"].is_a?(String) &&
             section["title"].is_a?(String) && section["markdown"].is_a?(String)
        errors.add(:note, "each section needs key, title and markdown")
      end
    end
  end
end
