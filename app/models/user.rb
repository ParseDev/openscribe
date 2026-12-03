class User < ApplicationRecord
  PASSWORD_MIN_LENGTH = 10

  has_secure_password
  has_many :sessions, dependent: :destroy
  has_many :visits, dependent: :destroy
  has_many :patients, dependent: :destroy
  has_many :settings, dependent: :destroy
  has_many :note_templates, dependent: :destroy
  has_many :stream_sessions, dependent: :delete_all

  normalizes :email_address, with: ->(e) { e.to_s.strip.downcase }

  validates :email_address, presence: true, length: { maximum: 254 }
  validates :email_address, format: { with: URI::MailTo::EMAIL_REGEXP }, uniqueness: { case_sensitive: false },
                            if: -> { email_address.present? }
  validates :password, length: { minimum: PASSWORD_MIN_LENGTH }, allow_nil: true
end
