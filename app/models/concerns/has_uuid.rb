# A random UUID that identifies the record outside the database: API ids and
# browser URLs. Integer ids never leave the server.
module HasUuid
  extend ActiveSupport::Concern

  included do
    attribute :uuid, :string, default: -> { SecureRandom.uuid }
    attr_readonly :uuid
    validates :uuid, presence: true
  end

  def to_param
    uuid
  end
end
