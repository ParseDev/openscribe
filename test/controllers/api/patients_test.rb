require "test_helper"

class ApiPatientsTest < ActionDispatch::IntegrationTest
  setup { sign_in_as users(:one) }

  test "index lists only the user's patients and searches by name" do
    get "/api/patients"
    assert_response :success
    names = JSON.parse(response.body).map { |p| p["name"] }
    assert_equal ["Alex One", "Sam Two"], names.sort

    get "/api/patients", params: { q: "sam" }
    assert_equal ["Sam Two"], JSON.parse(response.body).map { |p| p["name"] }
  end

  test "create and rename" do
    post "/api/patients", params: { patient: { name: "  Morgan   Example " } }
    assert_response :created
    body = JSON.parse(response.body)
    assert_equal "Morgan Example", body["name"]

    patch "/api/patients/#{patients(:alex).uuid}", params: { patient: { name: "Alex Renamed" } }
    assert_response :success
    assert_equal "Alex Renamed", visits(:one).reload.patient_name
  end

  test "show by UUID" do
    get "/api/patients/#{patients(:sam).uuid}"
    assert_response :success
    assert_equal({ "id" => patients(:sam).uuid, "name" => "Sam Two" }, JSON.parse(response.body).except("updated_at"))

    get "/api/patients/#{patients(:sam).id}"
    assert_response :not_found
    get "/api/patients/#{patients(:riley).uuid}"
    assert_response :not_found
  end

  test "create requires a name" do
    post "/api/patients", params: { patient: { name: " " } }
    assert_response :unprocessable_entity
  end

  test "cannot update another user's patient" do
    patch "/api/patients/#{patients(:riley).uuid}", params: { patient: { name: "Hijack" } }
    assert_response :not_found
    assert_equal "Riley Other", patients(:riley).reload.name
  end
end
