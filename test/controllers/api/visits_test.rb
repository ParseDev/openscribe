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

  test "create without a patient, then attach one" do
    post "/api/visits", params: { visit: { provider_name: "Dr. X", specialty: "Cardiology" } }
    assert_response :created
    body = JSON.parse(response.body)
    assert_nil body["patient_id"]
    assert_nil body["patient_name"]

    patch "/api/visits/#{body["id"]}", params: { visit: { patient_id: patients(:sam).uuid } }
    assert_response :success
    body = JSON.parse(response.body)
    assert_equal patients(:sam).uuid, body["patient_id"]
    assert_equal "Sam Two", body["patient_name"]
  end

  test "cannot attach another user's patient" do
    patch "/api/visits/#{visits(:one).uuid}", params: { visit: { patient_id: patients(:riley).uuid } }
    assert_response :unprocessable_entity
    assert_equal patients(:alex), visits(:one).reload.patient
  end

  test "visits and patients are addressed only by UUID" do
    uuid_format = /\A\h{8}-\h{4}-\h{4}-\h{4}-\h{12}\z/
    get "/api/visits"
    JSON.parse(response.body).each do |summary|
      assert_match uuid_format, summary["id"]
      assert_match uuid_format, summary["patient_id"]
    end

    get "/api/visits/#{visits(:one).id}"
    assert_response :not_found

    post "/api/visits", params: { visit: { status: "draft" } }
    body = JSON.parse(response.body)
    assert_match uuid_format, body["id"]
    assert_equal body["id"], Visit.order(:id).last.uuid

    patch "/api/visits/#{body["id"]}", params: { visit: { patient_id: patients(:sam).id } }
    assert_response :unprocessable_entity
    assert_equal ["Patient not found"], JSON.parse(response.body)["errors"]
  end

  test "patient_id null detaches the patient" do
    patch "/api/visits/#{visits(:one).uuid}", params: { visit: { patient_id: nil } }, as: :json
    assert_response :success
    body = JSON.parse(response.body)
    assert_nil body["patient_id"]
    assert_nil body["patient_name"]
  end

  test "update rejects malformed note" do
    patch "/api/visits/#{visits(:one).uuid}", params: { visit: { note: { "template" => "soap", "sections" => [{ "key" => "plan" }] } } }
    assert_response :unprocessable_entity
  end

  test "generate without transcript is rejected" do
    post "/api/visits/#{visits(:one).uuid}/note"
    assert_response :unprocessable_entity
  end

  test "generate streams SSE and persists the note" do
    visit = visits(:with_transcript)
    with_gateway(FakeGateway.new) do
      post "/api/visits/#{visit.uuid}/note"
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
      post "/api/visits/#{visit.uuid}/note", params: { section_key: "plan" }, as: :json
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
    post "/api/visits/#{visits(:with_transcript).uuid}/note"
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
      post "/api/visits/#{visits(:with_transcript).uuid}/note"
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
      post "/api/visits/#{visit.uuid}/note"
      assert_includes response.body, "event: error"
      refute_includes response.body, "event: done"
    end
    assert_equal "Existing content.", visit.reload.note_sections.first["markdown"]
  end

  test "generation streams a real RubyLLM response through SectionParser and saves the model" do
    Setting.put(@user, "llm.provider", "anthropic")
    Setting.put(@user, "llm.model", "claude-sonnet-4-5")
    Setting.put(@user, "llm.api_key", "sk-ant-user-one")
    deltas = ["## Subj", "ective\nCough for ten days.\n", "\n## Plan\n- Fluids\n"]
    events = deltas.map { |text| { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text } } }
    stub_request(:post, "https://api.anthropic.com/v1/messages")
      .with(headers: { "x-api-key" => "sk-ant-user-one" }) { |request|
        body = JSON.parse(request.body)
        body["model"].start_with?("claude-sonnet-4-5") && body["stream"] == true &&
          body["messages"].to_s.include?(visits(:with_transcript).transcript.to_s[0, 20])
      }
      .to_return(status: 200, headers: { "Content-Type" => "text/event-stream" },
                 body: sse_body(
                   { type: "message_start", message: { id: "m", model: "claude-sonnet-4-5", usage: { input_tokens: 120, output_tokens: 0 } } },
                   *events,
                   { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 15 } },
                   { type: "message_stop" }
                 ))

    usage = []
    callback = ->(event) { usage << event.payload }
    visit = visits(:with_transcript)
    ActiveSupport::Notifications.subscribed(callback, "openscribe.llm_usage") do
      post "/api/visits/#{visit.uuid}/note"
    end
    assert_response :success

    frames = response.body.split("\n\n").map do |frame|
      name = frame[/^event: (.+)$/, 1]
      [name, JSON.parse(frame[/^data: (.+)$/, 1])]
    end
    assert_equal [["section_start", { "key" => "subjective", "title" => "Subjective" }]], frames.select { |n, _| n == "section_start" }.first(1)
    assert_equal %w[subjective plan], frames.select { |n, _| n == "section_start" }.map { |_, d| d["key"] }
    assert_equal "Cough for ten days.", frames.select { |n, d| n == "delta" && d["key"] == "subjective" }.map { |_, d| d["text"] }.join.strip
    assert_equal ["done", { "model" => "claude-sonnet-4-5" }], frames.last

    visit.reload
    assert_equal "claude-sonnet-4-5", visit.model_used
    assert_equal %w[subjective plan], visit.note_sections.map { |s| s["key"] }
    assert_equal [{ provider: "anthropic", model: "claude-sonnet-4-5", input_tokens: 120, output_tokens: 15, user_id: @user.id }],
                 usage.map { |payload| payload.slice(:provider, :model, :input_tokens, :output_tokens, :user_id) }
    assert_equal [visit.id], usage.map { |payload| payload[:visit_id] }
  end

  test "a provider failure mid-stream becomes an error event without the upstream body" do
    Setting.put(@user, "llm.api_key", "sk-user")
    Setting.put(@user, "llm.model", "gpt-4o-mini")
    stub_request(:post, "https://api.openai.com/v1/responses")
      .to_return(status: 429, body: '{"error":{"message":"quota for sk-user exceeded"}}')
    post "/api/visits/#{visits(:with_transcript).uuid}/note"
    assert_includes response.body, "event: error"
    assert_includes response.body, "HTTP 429"
    refute_includes response.body, "sk-user"
  end
end
