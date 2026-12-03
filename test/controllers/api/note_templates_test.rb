require "test_helper"

class ApiNoteTemplatesTest < ActionDispatch::IntegrationTest
  setup do
    @user = users(:one)
    @other = users(:two)
    sign_in_as @user
    @mine = @user.note_templates.create!(name: "Mine", visit_prompt: "Mine only.",
                                         sections: [ { title: "Injury", prompt: "Mechanism." } ])
    @theirs = @other.note_templates.create!(name: "Theirs", visit_prompt: "Secret other prompt.",
                                            sections: [ { title: "Secret", prompt: "Hidden." } ])
  end

  def json = JSON.parse(response.body)

  def payload(**overrides)
    { name: "Sports medicine", visit_prompt: "Concise.",
      sections: [ { title: "Injury", prompt: "Mechanism." }, { title: "Plan", prompt: "Steps." } ] }.merge(overrides)
  end

  test "index lists built-ins flagged builtin and only my templates" do
    get "/api/note_templates"
    assert_response :success
    keys = json["templates"].map { |t| t["key"] }
    assert_equal [ "soap", "full", "procedure", @mine.key ], keys
    assert json["templates"].first["builtin"]
    refute_includes response.body, "Secret other prompt"
    assert_equal "soap", json["default"]
  end

  test "create, update and destroy my template" do
    post "/api/note_templates", params: payload, as: :json
    assert_response :created
    key = json["key"]
    assert_match(/\Acustom:\d+\z/, key)
    assert_equal %w[injury plan], json["sections"].map { |s| s["key"] }

    patch "/api/note_templates/#{key}", params: payload(name: "Renamed", sections: [ { title: "Only" } ]), as: :json
    assert_response :success
    assert_equal "Renamed", json["name"] || json["label"]
    assert_equal [ "only" ], json["sections"].map { |s| s["key"] }

    delete "/api/note_templates/#{key}"
    assert_response :success
    assert_nil NoteTemplate.find_by(id: NoteTemplate.id_from_key(key))
  end

  test "validation errors are returned per field" do
    post "/api/note_templates", params: payload(name: "", sections: [ { title: "" } ]), as: :json
    assert_response :unprocessable_entity
    assert_equal "Give the template a name.", json["errors"]["name"]
    assert_equal "Give this section a title.", json["errors"]["sections.0.title"]
  end

  test "another account's template is not found for show, update or destroy" do
    get "/api/note_templates/#{@theirs.key}"
    assert_response :not_found
    patch "/api/note_templates/#{@theirs.id}", params: payload, as: :json
    assert_response :not_found
    delete "/api/note_templates/#{@theirs.key}"
    assert_response :not_found
    assert_equal "Theirs", @theirs.reload.name
  end

  test "deleting the default template falls back to SOAP" do
    put "/api/settings", params: { settings: { template: @mine.key } }
    assert_response :success
    assert_equal @mine.key, Setting.get(@user, "llm.template")

    delete "/api/note_templates/#{@mine.key}"
    assert_response :success
    assert json["default_reset"]
    assert_equal "soap", json["default"]
    assert_equal "soap", Setting.get(@user, "llm.template")
  end

  test "settings refuse another account's template as the default" do
    put "/api/settings", params: { settings: { template: @theirs.key } }
    assert_response :unprocessable_entity
    put "/api/settings", params: { settings: { template: "nonsense" } }
    assert_response :unprocessable_entity
    assert_equal "soap", Setting.get(@user, "llm.template")
  end

  test "catalog and settings include my templates" do
    get "/api/catalog"
    assert_includes json["templates"].keys, @mine.key
    refute_includes json["templates"].keys, @theirs.key
    get "/api/settings"
    assert_equal "Mine", json["templates"][@mine.key]["label"]
  end

  test "requires a signed-in user" do
    sign_out
    get "/api/note_templates"
    assert_response :unauthorized
  end

  test "draft runs through the gateway and returns an unsaved template" do
    gateway = Class.new do
      def stream_chat(**)
        '{"name":"Dermatology","visit_prompt":"Short.","sections":[{"title":"Lesion","prompt":"Size, colour."}]}'
      end
    end.new
    with_gateway(gateway) do
      assert_no_difference -> { NoteTemplate.count } do
        post "/api/note_templates/draft", params: { description: "Skin checks" }, as: :json
      end
    end
    assert_response :success
    assert_equal "Dermatology", json["name"]
    assert_equal [ { "title" => "Lesion", "prompt" => "Size, colour." } ], json["sections"]
  end

  test "draft errors are 422 with a message" do
    post "/api/note_templates/draft", params: { description: "" }, as: :json
    assert_response :unprocessable_entity
    assert_equal "Describe the note you want.", json["error"]
  end

  test "draft honours the resolver's authorize! hook" do
    previous = Rails.configuration.x.openscribe.provider_resolver
    denying = Class.new(ProviderResolver) do
      def authorize!(_user, operation)
        raise ProviderResolver::Denied.new("No #{operation} today.", status: :payment_required)
      end
    end
    Rails.configuration.x.openscribe.provider_resolver = denying
    post "/api/note_templates/draft", params: { description: "Skin checks" }, as: :json
    assert_response :payment_required
    assert_equal "No generate today.", json["error"]
  ensure
    Rails.configuration.x.openscribe.provider_resolver = previous
  end

  test "generate uses my custom template and ignores another account's" do
    visit = visits(:with_transcript)
    seen = []
    gateway = Class.new do
      define_method(:model) { "m" }
      define_method(:stream_chat) do |system:, user:, **, &block|
        seen << system
        block.call("## Injury\nTwisted ankle.\n")
      end
    end.new
    with_gateway(gateway) do
      post "/api/visits/#{visit.id}/generate", params: { template: @mine.key }, as: :json
      assert_equal @mine.key, visit.reload.note["template"]
      assert_equal "injury", visit.note["sections"].first["key"]

      post "/api/visits/#{visit.id}/generate", params: { template: @theirs.key }, as: :json
      assert_equal "soap", visit.reload.note["template"]
    end
    assert_includes seen.first, "Mine only."
    refute_includes seen.last, "Secret other prompt"
  end
end
