require "test_helper"

class UserTest < ActiveSupport::TestCase
  test "normalizes email to stripped lowercase" do
    user = User.new(email_address: " DOWNCASED@EXAMPLE.COM ")
    assert_equal("downcased@example.com", user.email_address)
  end

  test "validates email format and case-insensitive uniqueness" do
    assert_not User.new(email_address: "not-an-email", password: "long-enough-pw").valid?
    assert_not User.new(email_address: "", password: "long-enough-pw").valid?

    duplicate = User.new(email_address: " ONE@Example.com ", password: "long-enough-pw")
    assert_not duplicate.valid?
    assert_includes duplicate.errors[:email_address], "An account with this email already exists. Log in instead."
  end

  test "requires a password of at least 10 characters" do
    user = User.new(email_address: "new@example.com", password: "short-pw1")
    assert_not user.valid?
    assert_includes user.errors[:password], "Use at least 10 characters."
    user.password = "long-enough"
    assert user.valid?
  end
end
