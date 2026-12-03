class Patient < ApplicationRecord
  include HasUuid

  belongs_to :user
  has_many :visits

  normalizes :name, with: ->(name) { name.to_s.squish }

  validates :name, presence: true, length: { maximum: 200 }

  # visits.patient_name caches the name for search and listing.
  after_update_commit -> { visits.update_all(patient_name: name) }, if: :saved_change_to_name?
  before_destroy -> { visits.update_all(patient_id: nil, patient_name: nil) }

  def self.search(query)
    return all if query.blank?
    where("lower(name) LIKE ?", "%#{sanitize_sql_like(query.to_s.downcase.squish)}%")
  end
end
