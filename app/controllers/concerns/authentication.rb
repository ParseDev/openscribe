module Authentication
  extend ActiveSupport::Concern

  APP_PATH = "/visits".freeze

  included do
    before_action :require_authentication
    helper_method :authenticated?, :current_user
  end

  class_methods do
    def allow_unauthenticated_access(**options)
      skip_before_action :require_authentication, **options
    end
  end

  private
    def authenticated?
      resume_session.present?
    end

    def current_user
      Current.user
    end

    def require_authentication
      resume_session || request_authentication
    end

    def resume_session
      Current.session ||= find_session_by_cookie
    end

    def find_session_by_cookie
      Session.find_by(id: cookies.signed[:session_id]) if cookies.signed[:session_id]
    end

    def request_authentication
      if api_request?
        render json: { error: "Sign in required" }, status: :unauthorized
      else
        redirect_to login_path
      end
    end

    def api_request?
      request.path.start_with?("/api/") || request.path == "/api" || request.format.json?
    end

    def redirect_signed_in_user
      redirect_to APP_PATH if authenticated?
    end

    def after_authentication_url
      APP_PATH
    end

    def start_new_session_for(user)
      # Drop any pre-login session state (session fixation).
      reset_session
      user.sessions.create!(user_agent: request.user_agent.to_s.first(255), ip_address: request.remote_ip).tap do |session|
        Current.session = session
        cookies.signed.permanent[:session_id] = {
          value: session.id, httponly: true, same_site: :lax, secure: request.ssl?
        }
      end
    end

    def terminate_session
      Current.session&.destroy
      Current.session = nil
      cookies.delete(:session_id)
      reset_session
    end
end
