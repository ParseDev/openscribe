ENV["RAILS_ENV"] ||= "test"
require_relative "../config/environment"
require "rails/test_help"
require_relative "test_helpers/session_test_helper"
require "webmock/minitest"

module ActiveSupport
  class TestCase
    fixtures :all

    setup { ApplicationController.rate_limit_store.clear }

    def with_env(values)
      previous = values.keys.to_h { |key| [key, ENV[key]] }
      values.each { |key, value| ENV[key] = value }
      yield
    ensure
      previous.each { |key, value| ENV[key] = value }
    end

    # minitest 6 dropped minitest/mock's Object#stub; swap a gateway double in
    # for LlmGateway.from_settings for the duration of the block.
    def with_gateway(fake)
      original = LlmGateway.method(:from_settings)
      LlmGateway.define_singleton_method(:from_settings) { |*| fake }
      yield
    ensure
      LlmGateway.define_singleton_method(:from_settings, original)
    end
  end
end
