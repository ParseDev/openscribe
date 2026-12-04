require "test_helper"

class TemplateDraftTest < ActiveSupport::TestCase
  class ScriptedGateway
    attr_reader :calls

    def initialize(reply)
      @reply = reply
      @calls = []
    end

    def stream_chat(**kwargs)
      @calls << kwargs
      @reply
    end
  end

  test "parses a fenced JSON answer and repairs the fields" do
    reply = <<~TEXT
      ```json
      {"name": "  Knee   follow-up ", "visit_prompt": "Brief.",
       "sections": [{"title": "## 1. Knee exam", "prompt": "ROM and effusion."},
                    {"heading": "Plan", "instructions": "Next steps."},
                    {"title": "plan", "prompt": "dup"}, {"title": ""}, "Imaging"]}
      ```
    TEXT
    gateway = ScriptedGateway.new(reply)
    draft = TemplateDraft.generate(user: users(:one), description: "Knee follow-up visits", gateway: gateway)
    assert_equal "Knee follow-up", draft["name"]
    assert_equal "Brief.", draft["visit_prompt"]
    assert_equal [ { "title" => "Knee exam", "prompt" => "ROM and effusion." },
                  { "title" => "Plan", "prompt" => "Next steps." },
                  { "title" => "Imaging", "prompt" => "" } ], draft["sections"]
    assert_equal "template_draft", gateway.calls.first[:operation]
    assert_includes gateway.calls.first[:user], "Knee follow-up visits"
  end

  test "finds the JSON object inside chatter and caps the section count" do
    sections = Array.new(40) { |i| { title: "S#{i}", prompt: "p" } }
    reply = "Sure! Here it is: #{JSON.generate(name: 'Big', sections: sections)} Hope this helps."
    draft = TemplateDraft.repair(reply)
    assert_equal 30, draft["sections"].size
  end

  test "an unusable answer is an error, never a partial save" do
    assert_raises(TemplateDraft::Error) { TemplateDraft.repair("I cannot help with that.") }
    assert_raises(TemplateDraft::Error) { TemplateDraft.repair('{"name": "x", "sections": []}') }
  end

  test "the description is required and bounded" do
    assert_raises(TemplateDraft::Error) { TemplateDraft.generate(user: users(:one), description: " ") }
    assert_raises(TemplateDraft::Error) do
      TemplateDraft.generate(user: users(:one), description: "x" * 4001)
    end
  end
end
