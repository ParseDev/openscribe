class ApplicationController < ActionController::Base
  # The SPA reads the token from <meta name="csrf-token"> on /app and sends it
  # as X-CSRF-Token. Local-first means no cookie session hardening beyond this.
  protect_from_forgery with: :exception

  rescue_from ActionController::InvalidAuthenticityToken do
    render json: { error: "Invalid CSRF token. Reload the app page." },
           status: :unprocessable_entity
  end
end
