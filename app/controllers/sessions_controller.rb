class SessionsController < ApplicationController
  include AuthPage

  allow_unauthenticated_access only: %i[new create]
  before_action :redirect_signed_in_user, only: %i[new create]
  rate_limit to: 10, within: 3.minutes, only: :create, name: "login",
             store: rate_limit_store, with: -> { render_login_error("Too many attempts. Try again in a few minutes.", :too_many_requests) }

  def new
  end

  def create
    if (user = User.authenticate_by(email_address: params[:email_address].to_s, password: params[:password].to_s))
      start_new_session_for user
      redirect_to after_authentication_url, status: :see_other
    else
      render_login_error("That email and password don't match an account.", :unprocessable_entity)
    end
  end

  def destroy
    terminate_session
    if api_request? || request.xhr?
      head :no_content
    else
      redirect_to root_path, status: :see_other
    end
  end

  private
    def render_login_error(message, status)
      @email_address = params[:email_address].to_s.strip
      @error = message
      render :new, status: status
    end
end
