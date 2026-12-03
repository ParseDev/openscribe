require "test_helper"

class AuthTest < ActionDispatch::IntegrationTest
  test "signup page renders the styled, self-contained form" do
    get "/signup"
    assert_response :success
    assert_includes response.body, "Create account"
    assert_includes response.body, 'href="/login"'
    assert_includes response.body, 'href="/"'
    assert_includes response.body, "DM+Sans"
    assert_includes response.body, "#1e40af"
    csp = response.headers.fetch("Content-Security-Policy")
    assert_includes csp, "form-action 'self'"
    assert_includes csp, "default-src 'none'"
    refute_includes csp, "'unsafe-inline'"
    nonce = csp[/style-src [^;]*'nonce-([^']+)'/, 1]
    assert nonce, "style-src carries a nonce"
    assert_includes response.body, %(<style nonce="#{nonce}">)
  end

  test "signup creates an account with sample visits, signs in and redirects to the app" do
    assert_difference -> { User.count } => 1, -> { Visit.count } => 2 do
      post "/signup", params: { user: { email_address: "  New.Person@Example.COM ", password: "correct-horse" } }
    end
    assert_redirected_to "/visits"
    assert cookies[:session_id].present?

    user = User.find_by!(email_address: "new.person@example.com")
    visits = user.visits.order(:occurred_at).to_a
    assert_equal 2, visits.size
    assert visits.one? { |v| v.note_sections.any? && v.status == "done" }, "one finished SOAP note"
    assert visits.one? { |v| v.note.nil? && v.transcript.present? }, "one transcript-only visit"

    get "/api/visits"
    assert_response :success
    assert_equal visits.map(&:patient_name).sort, JSON.parse(response.body).map { |v| v["patient_name"] }.sort
  end

  test "signup publishes openscribe.user_created once the account is committed" do
    events = []
    callback = ->(event) { events << event.payload }
    ActiveSupport::Notifications.subscribed(callback, "openscribe.user_created") do
      post "/signup", params: { user: { email_address: "event@example.com", password: "correct-horse" } }
      post "/signup", params: { user: { email_address: "bad", password: "correct-horse" } }
    end
    assert_equal [{ user_id: User.find_by!(email_address: "event@example.com").id }], events
  end

  test "signup shows inline errors" do
    assert_no_difference -> { User.count } do
      post "/signup", params: { user: { email_address: "nope", password: "short" } }
    end
    assert_response :unprocessable_entity
    assert_includes response.body, "Enter a valid email address."
    assert_includes response.body, "Use at least 10 characters."
    assert_includes response.body, 'value="nope"'

    post "/signup", params: { user: { email_address: "ONE@example.com", password: "long-enough-pw" } }
    assert_response :unprocessable_entity
    assert_includes response.body, "An account with this email already exists."
  end

  test "login, then logout" do
    get "/login"
    assert_response :success
    assert_includes response.body, "Log in"
    assert_includes response.body, 'href="/signup"'

    post "/login", params: { email_address: " One@Example.com ", password: "password-123" }
    assert_redirected_to "/visits"
    get "/visits"
    assert_response :success

    delete "/logout"
    assert_redirected_to "/"
    get "/visits"
    assert_redirected_to "/login"
  end

  test "logout also accepts POST and a JSON fetch" do
    sign_in_as users(:one)
    post "/logout"
    assert_redirected_to "/"

    sign_in_as users(:one)
    delete "/logout", headers: { "Accept" => "application/json" }
    assert_response :no_content
    get "/api/visits"
    assert_response :unauthorized
  end

  test "login failure renders an inline error without revealing which field was wrong" do
    post "/login", params: { email_address: "one@example.com", password: "wrong-password" }
    assert_response :unprocessable_entity
    assert_includes response.body, "That email and password don&#39;t match an account."
    assert_includes response.body, 'value="one@example.com"'
    assert cookies[:session_id].blank?
  end

  test "signed-in users skip the auth pages" do
    sign_in_as users(:one)
    get "/login"
    assert_redirected_to "/visits"
    get "/signup"
    assert_redirected_to "/visits"
    post "/login", params: { email_address: "two@example.com", password: "password-123" }
    assert_redirected_to "/visits"
  end

  test "forms work with forgery protection enabled" do
    with_forgery_protection do
      get "/signup"
      token = response.body[/name="authenticity_token" value="([^"]+)"/, 1]
      assert token.present?

      post "/signup", params: { user: { email_address: "forged@example.com", password: "long-enough-pw" } }
      assert_redirected_to "/signup"
      assert_not User.exists?(email_address: "forged@example.com")

      post "/signup", params: { authenticity_token: token,
                                user: { email_address: "real@example.com", password: "long-enough-pw" } }
      assert_redirected_to "/visits"

      get "/visits"
      csrf = response.body[/name="csrf-token" content="([^"]+)"/, 1]
      delete "/logout", headers: { "X-CSRF-Token" => csrf, "Accept" => "application/json" }
      assert_response :no_content

      get "/login"
      token = response.body[/name="authenticity_token" value="([^"]+)"/, 1]
      post "/login", params: { authenticity_token: token, email_address: "real@example.com", password: "long-enough-pw" }
      assert_redirected_to "/visits"
    end
  end

  test "login is rate limited to 10 attempts per 3 minutes per IP" do
    10.times do
      post "/login", params: { email_address: "one@example.com", password: "wrong-password" }
      assert_response :unprocessable_entity
    end
    post "/login", params: { email_address: "one@example.com", password: "password-123" }
    assert_response :too_many_requests
    assert_includes response.body, "Too many attempts"

    travel 4.minutes do
      post "/login", params: { email_address: "one@example.com", password: "password-123" }
      assert_redirected_to "/visits"
    end
  end

  test "signup is rate limited to 5 per hour per IP" do
    5.times do |i|
      post "/signup", params: { user: { email_address: "bulk#{i}@example.com", password: "long-enough-pw" } }
      assert_redirected_to "/visits"
      delete "/logout"
    end
    assert_no_difference -> { User.count } do
      post "/signup", params: { user: { email_address: "bulk5@example.com", password: "long-enough-pw" } }
    end
    assert_response :too_many_requests
  end

  private
    def with_forgery_protection
      original = ActionController::Base.allow_forgery_protection
      ActionController::Base.allow_forgery_protection = true
      yield
    ensure
      ActionController::Base.allow_forgery_protection = original
    end
end
