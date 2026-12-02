require "test_helper"

# Stands in for LlmGateway during controller tests: yields canned deltas like a
# real stream would.
class FakeGateway
  attr_reader :model

  def initialize(model: "test-model")
    @model = model
  end

  def stream_chat(system:, user:, temperature: 0.2, max_tokens: 4000)
    yield "## Subjective\nHeadache since Monday, worse in the mornings.\n"
    yield "\n## Plan\n- Rest, hydration\n- Ibuprofen PRN\n"
  end
end

class ApiVisitsTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    sign_in_as @user
  end

  test "index lists newest first with summaries" do
    get "/api/visits"
    assert_response :success
    names = JSON.parse(response.body).map { |v| v["patient_name"] }
    assert_equal ["Sam Two", "Alex One"], names
  end

  test "index search" do
    get "/api/visits", params: { q: "alex" }
    body = JSON.parse(response.body)
    assert_equal 1, body.size
    assert_equal "Alex One", body.first["patient_name"]
  end

  test "create, update note, destroy" do
    post "/api/visits", params: { visit: { patient_name: "New Patient", provider_name: "Dr. X" } }
    assert_response :created
    id = JSON.parse(response.body)["id"]

    note = { "template" => "soap",
             "sections" => [{ "key" => "plan", "title" => "Plan", "markdown" => "**bold** ok" }] }
    patch "/api/visits/#{id}", params: { visit: { note: note, status: "in_review" } }
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal "**bold** ok", body["note"]["sections"].first["markdown"]
    assert_equal "in_review", body["status"]

    delete "/api/visits/#{id}"
    assert_response :no_content
  end

  test "create rejects missing patient" do
    post "/api/visits", params: { visit: { provider_name: "Dr. X" } }
    assert_response :unprocessable_entity
  end

  test "update rejects malformed note" do
    patch "/api/visits/#{visits(:one).id}", params: { visit: { note: { "template" => "soap", "sections" => [{ "key" => "plan" }] } } }
    assert_response :unprocessable_entity
  end

  test "generate without transcript is rejected" do
    post "/api/visits/#{visits(:one).id}/generate"
    assert_response :unprocessable_entity
  end

  test "generate streams SSE and persists the note" do
    visit = visits(:with_transcript)
    with_gateway(FakeGateway.new) do
      post "/api/visits/#{visit.id}/generate"
      assert_response :success
      assert_equal "text/event-stream", response.media_type
      assert_includes response.body, "event: section_start"
      assert_includes response.body, "event: delta"
      assert_includes response.body, "event: done"
    end
    visit.reload
    assert_equal %w[subjective plan], visit.note_sections.map { |s| s["key"] }
    assert_includes visit.note_sections.last["markdown"], "Ibuprofen"
    assert_equal "test-model", visit.model_used
    assert_equal "in_review", visit.status
  end

  test "generate single section updates only that section and preserves others" do
    visit = visits(:with_transcript)
    visit.update!(
      note: {
        "template" => "soap",
        "sections" => [
          { "key" => "subjective", "title" => "Subjective", "markdown" => "Original subjective." },
          { "key" => "plan", "title" => "Plan", "markdown" => "Original plan." }
        ]
      }
    )
    single_section_gateway = Class.new do
      def model = "regen-model"
      def stream_chat(system:, user:, **kw)
        yield "## Plan\n- Updated rest and fluids\n- Follow up in 1 week\n"
      end
    end.new

    with_gateway(single_section_gateway) do
      post "/api/visits/#{visit.id}/generate", params: { section_key: "plan" }, as: :json
      assert_response :success
      assert_equal "text/event-stream", response.media_type
      assert_includes response.body, "event: section_start"
      assert_includes response.body, "event: delta"
      assert_includes response.body, "event: done"
    end

    visit.reload
    assert_equal %w[subjective plan], visit.note_sections.map { |s| s["key"] }
    assert_equal "Original subjective.", visit.note_sections[0]["markdown"]
    assert_includes visit.note_sections[1]["markdown"], "Updated rest and fluids"
    assert_equal "regen-model", visit.model_used
  end

  test "generate returns 422 json when settings lack api key" do
    Setting.put(@user, "llm.provider", "openai")
    Setting.put(@user, "llm.api_key", nil)
    post "/api/visits/#{visits(:with_transcript).id}/generate"
    assert_response :unprocessable_entity
    body = JSON.parse(response.body)
    assert_match(/API key/i, body["errors"].first)
  end

  test "generate emits error event when the gateway fails" do
    failing = Class.new do
      def model = "x"
      def stream_chat(system:, user:, **kw)
        raise LlmGateway::Error, "no key configured"
      end
    end.new
    with_gateway(failing) do
      post "/api/visits/#{visits(:with_transcript).id}/generate"
      assert_includes response.body, "event: error"
      assert_includes response.body, "no key configured"
    end
  end

  test "generation leaves the original note intact if the provider sends only a heading" do
    gateway = Class.new do
      def model = "empty-fixture"
      def stream_chat(**)
        yield "## Plan\n"
      end
    end.new
    visit = visits(:with_transcript)
    visit.update!(note: { "template" => "soap", "sections" => [
      { "key" => "plan", "title" => "Plan", "markdown" => "Existing content." }
    ] })

    with_gateway(gateway) do
      post "/api/visits/#{visit.id}/generate"
      assert_includes response.body, "event: error"
      refute_includes response.body, "event: done"
    end
    assert_equal "Existing content.", visit.reload.note_sections.first["markdown"]
  end
end
