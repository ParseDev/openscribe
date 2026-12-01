ENV["RAILS_ENV"] ||= "test"
require_relative "../config/environment"
require "rails/test_help"
require "webmock/minitest"

module ActiveSupport
  class TestCase
    fixtures :all

    # minitest 6 dropped minitest/mock's Object#stub; swap a gateway double in
    # for LlmGateway.from_settings for the duration of the block.
    def with_gateway(fake)
      original = LlmGateway.method(:from_settings)
      LlmGateway.define_singleton_method(:from_settings) { fake }
      yield
    ensure
      LlmGateway.define_singleton_method(:from_settings, original)
    end
  end
end
