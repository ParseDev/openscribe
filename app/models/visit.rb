class Visit < ApplicationRecord
  include HasUuid

  STATUSES = %w[draft in_review done].freeze
  MAX_TRANSCRIPT_LENGTH = 60_000

  belongs_to :user
  belongs_to :patient, optional: true, touch: true
  has_many :live_transcriptions, dependent: :delete_all

  before_validation { self.occurred_at ||= Time.current }
  before_validation :sync_patient

  validates :status, inclusion: { in: STATUSES }
  validate :patient_belongs_to_owner
  validates :transcript, length: { maximum: MAX_TRANSCRIPT_LENGTH,
                                   message: "is too long (maximum is 60,000 characters)" }
  validate :note_shape

  def note_sections
    Array(note.is_a?(Hash) ? note["sections"] : nil)
  end

  private

  # A visit can exist without a patient. Setting patient_id attaches a patient;
  # setting only patient_name (older API clients, sample data) attaches the
  # owner's patient with that name, creating it if needed. patient_name always
  # mirrors the attached patient.
  def sync_patient
    if patient_id_changed? || !patient_name_changed?
      self.patient_name = patient&.name
    elsif patient_name.to_s.squish.empty?
      self.patient = nil
      self.patient_name = nil
    elsif user
      name = patient_name.to_s.squish
      self.patient = user.patients.find_by(name: name) || user.patients.new(name: name)
      self.patient_name = patient.name
    end
  end

  def patient_belongs_to_owner
    errors.add(:patient, "must belong to you") if patient && patient.user_id != user_id
  end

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
