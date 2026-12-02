require "ruby_llm"
require "faraday/net_http"

# RubyLLM is configured WITHOUT any API keys. Keys belong to individual
# accounts (or to the administrator, see OPENSCRIBE_LLM_* in the README), and
# LlmGateway passes them through a per-request RubyLLM.context so two users
# never share a key across threads.

# Faraday's Net::HTTP adapter, plus the SSRF pin from NetworkGuard: when a
# user-supplied base URL passed the hosted-instance check, connect to the
# address that was vetted rather than resolving the hostname again.
class PinnedNetHttpAdapter < Faraday::Adapter::NetHttp
  def net_http_connection(env)
    http = super
    pinned = NetworkGuard.pinned_address_for(env[:url].hostname)
    http.ipaddr = pinned if pinned
    http
  end
end
Faraday::Adapter.register_middleware(openscribe_pinned_net_http: PinnedNetHttpAdapter)

RubyLLM.configure do |config|
  config.faraday_adapter = :openscribe_pinned_net_http
  config.logger = Rails.logger
  # Prompts carry transcripts. Never write request or response bodies to logs.
  config.log_bodies = false
  config.request_timeout = 300
  config.max_retries = Rails.env.test? ? 0 : 2
  # `bin/rails openscribe:models:refresh` writes the refreshed registry here.
  # Until it exists, RubyLLM reads the registry bundled with the gem.
  config.model_registry_file = ENV["OPENSCRIBE_MODEL_REGISTRY"].presence ||
                               Rails.root.join("storage", "ruby_llm_models.json").to_s
end

# OpenScribe does not use RubyLLM's usage ledger table. Usage is published as
# the generic "openscribe.llm_usage" notification instead (see LlmGateway).
Rails.application.config.after_initialize do
  RubyLLM::Accounting::Usage.ledger = nil if defined?(RubyLLM::Accounting::Usage)
end
ActiveSupport.on_load(:active_record) do
  RubyLLM::Accounting::Usage.ledger = nil if defined?(RubyLLM::Accounting::Usage)
end
