class RegistrationsController < ApplicationController
  include AuthPage

  allow_unauthenticated_access only: %i[new create]
  before_action :redirect_signed_in_user, only: %i[new create]
  rate_limit to: 5, within: 1.hour, only: :create, name: "signup",
             store: rate_limit_store, with: -> {
               @user = User.new(email_address: params.dig(:user, :email_address).to_s)
               @error = "Too many sign-ups from this network. Try again later."
               render :new, status: :too_many_requests
             }

  def new
    @user = User.new
  end

  def create
    @user = User.new(params.expect(user: %i[email_address password]))
    created = User.transaction do
      @user.save && SampleVisits.create_for(@user)
    end
    if created
      start_new_session_for @user
      redirect_to after_authentication_url, status: :see_other
    else
      render :new, status: :unprocessable_entity
    end
  rescue ActiveRecord::RecordNotUnique
    @user.errors.add(:email_address, "has already been taken")
    render :new, status: :unprocessable_entity
  end
end
