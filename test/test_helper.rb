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
      LlmGateway.define_singleton_method(:from_settings) { |*, **| fake }
      yield
    ensure
      LlmGateway.define_singleton_method(:from_settings, original)
    end

    # Same for the speech-to-text adapter built by Transcription.from_settings.
    def with_transcriber(fake)
      original = Transcription.method(:from_settings)
      Transcription.define_singleton_method(:from_settings) { |*, **| fake }
      yield
    ensure
      Transcription.define_singleton_method(:from_settings, original)
    end

    # Clears every OPENSCRIBE_* managed setting for the block, then applies
    # the given ones.
    def with_managed(values = {})
      cleared = ManagedSettings::ENV_VARS.values.to_h { |var| [var, nil] }
      with_env(cleared.merge(values)) { yield }
    end

    # Server-sent events body for stubbed providers.
    def sse_body(*events)
      events.map { |event| event.is_a?(String) ? "data: #{event}\n\n" : "data: #{::JSON.generate(event)}\n\n" }.join
    end

    def openai_responses_stream(*deltas, input_tokens: 12, output_tokens: 7)
      events = deltas.map do |delta|
        { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: delta }
      end
      events << { type: "response.completed",
                  response: { id: "resp_1", model: "gpt-4o-mini", status: "completed", output: [],
                              usage: { input_tokens: input_tokens, output_tokens: output_tokens } } }
      sse_body(*events)
    end
  end
end
