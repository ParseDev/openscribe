require_relative "boot"

require "rails"
require "ipaddr"
# Pick the frameworks you want:
require "active_model/railtie"
require "active_job/railtie"
require "active_record/railtie"
# require "active_storage/engine"
require "action_controller/railtie"
# require "action_mailer/railtie"
# require "action_mailbox/engine"
# require "action_text/engine"
require "action_view/railtie"
require "action_cable/engine"
require "rails/test_unit/railtie"

# Require the gems listed in Gemfile, including any gems
# you've limited to :test, :development, or :production.
Bundler.require(*Rails.groups)

module Openscribe
  class Application < Rails::Application
    # Initialize configuration defaults for originally generated Rails version.
    config.load_defaults 8.1

    # Please, add to the `ignore` list any other `lib` subdirectories that do
    # not contain `.rb` files, or that should not be reloaded or eager loaded.
    # Common ones are `templates`, `generators`, or `middleware`, for example.
    config.autoload_lib(ignore: %w[assets tasks])

    # Configuration for the application, engines, and railties goes here.
    #
    # These settings can be overridden in specific environments using the files
    # in config/environments, which are processed later.
    #
    # config.time_zone = "Central Time (US & Canada)"
    # config.eager_load_paths << Rails.root.join("extras")

    # Don't generate system test files.
    config.generators.system_tests = nil

    # Active Record encryption (settings values, including provider API keys).
    # Production must supply real keys; generate them with
    # `bin/rails db:encryption:init`. Development and test use fixed fake keys.
    encryption_env = {
      primary_key: "ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY",
      deterministic_key: "ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY",
      key_derivation_salt: "ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT"
    }
    missing = encryption_env.values.select { |name| ENV[name].blank? }
    if missing.any? && Rails.env.production? && ENV["SECRET_KEY_BASE_DUMMY"].blank?
      raise "Missing #{missing.join(", ")}. Generate values with `bin/rails db:encryption:init` " \
            "and set them in the environment (see deploy/.env.example)."
    end
    encryption_env.each do |setting, name|
      config.active_record.encryption.public_send(
        "#{setting}=", ENV[name].presence || "openscribe-insecure-#{Rails.env}-#{setting}-not-a-secret"
      )
    end

    # Behind Caddy in Docker, requests arrive from private bridge addresses.
    # Trust those hops so request.remote_ip is the real client address.
    config.action_dispatch.trusted_proxies = [
      "127.0.0.0/8", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"
    ].map { |range| IPAddr.new(range) }
  end
end
