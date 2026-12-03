require "test_helper"

class PagesTest < ActionDispatch::IntegrationTest
  test "landing page renders sign-up, GitHub and self-host links" do
    get "/"
    assert_response :success
    assert_includes response.body, "OpenScribe"
    assert_includes response.body, "https://github.com/ParseDev/openscribe"
    assert_includes response.body, "bin/setup"
    assert_includes response.body, "bin/dev"
    assert_includes response.body, 'href="/signup"'
    assert_includes response.body, 'href="/login"'
  end

  test "app page mounts the React SPA with Vite assets and fonts" do
    sign_in_as users(:one)
    get "/visits"
    assert_response :success
    assert_includes response.body, 'id="openscribe-app"'
    assert_includes response.body, "DM+Sans"
    assert_match(/openscribe-.*\.js/, response.body)
    assert_match(/openscribe-.*\.css/, response.body)
    csp = response.headers.fetch("Content-Security-Policy")
    assert_includes csp, "default-src 'none'"
    assert_includes csp, "frame-ancestors 'none'"
    assert_includes csp, "script-src 'self'"
    refute_includes csp, "'unsafe-inline'"
    assert_includes response.body, '<meta name="openscribe-user-email" content="one@example.com">'
    assert_includes response.body, '<meta name="openscribe-hosted" content="false">'
  end

  test "app page flags hosted mode" do
    sign_in_as users(:one)
    with_env("HOSTED" => "true") do
      get "/visits"
    end
    assert_includes response.body, '<meta name="openscribe-hosted" content="true">'
  end

  test "a visit URL serves the workspace; old /app URLs redirect" do
    sign_in_as users(:one)
    get "/visits/#{visits(:one).uuid}"
    assert_response :success
    assert_includes response.body, 'id="openscribe-app"'

    get "/app"
    assert_redirected_to "/visits"
    assert_response :moved_permanently
    get "/app", params: { visit: visits(:one).id }
    assert_redirected_to "/visits/#{visits(:one).uuid}"
    get "/app", params: { visit: visits(:other_user_visit).id }
    assert_redirected_to "/visits"
  end
end
