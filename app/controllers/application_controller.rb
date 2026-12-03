class ApplicationController < ActionController::Base
  include Authentication

  # The SPA reads the token from <meta name="csrf-token"> on /visits and sends it
  # as X-CSRF-Token; the server-rendered auth forms embed it as a hidden field.
  protect_from_forgery with: :exception

  # Shared by every rate_limit so tests can swap in a real store while
  # Rails.cache stays a null store there.
  def self.rate_limit_store
    @@rate_limit_store ||= Rails.env.test? ? ActiveSupport::Cache::MemoryStore.new : Rails.cache
  end

  rescue_from ActionController::InvalidAuthenticityToken do
    if api_request?
      render json: { error: "Invalid CSRF token. Reload the app page." },
             status: :unprocessable_entity
    else
      redirect_to request.path == "/signup" ? signup_path : login_path,
                  alert: "Your form expired. Try again."
    end
  end

  # Records are always looked up through the signed-in user, so another
  # account's visit is indistinguishable from a missing one.
  rescue_from ActiveRecord::RecordNotFound do
    if api_request?
      render json: { error: "Not found" }, status: :not_found
    else
      render plain: "Not found", status: :not_found
    end
  end

  # A ProviderResolver refused the request (see ProviderResolver#authorize!).
  rescue_from ProviderResolver::Denied, with: :render_denied

  private
    def render_denied(denied)
      body = (denied.details || {}).merge(error: denied.message)
      if api_request?
        render json: body, status: denied.status
      else
        render plain: denied.message, status: denied.status
      end
    end

    def render_rate_limited_json
      render json: { error: "Too many requests. Try again later." }, status: :too_many_requests
    end
end
