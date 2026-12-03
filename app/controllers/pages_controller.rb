class PagesController < ApplicationController
  allow_unauthenticated_access only: :landing

  content_security_policy(only: :app) do |policy|
    policy.default_src :none
    policy.base_uri :none
    policy.frame_ancestors :none
    policy.form_action :self
    development = Rails.env.development?
    policy.script_src :self, *(development ? [ "http://localhost:3101" ] : [])
    policy.style_src :self, "https://fonts.googleapis.com"
    policy.font_src "https://fonts.gstatic.com"
    policy.img_src :self, :data
    # Live speech-to-text: the browser opens the provider WebSocket itself
    # with a short-lived credential minted by the server.
    policy.connect_src :self, *Transcription::Streaming.websocket_origins,
                       *(development ? [ "http://localhost:3101", "ws://localhost:3101" ] : [])
  end

  def landing
    render layout: false
  end

  def app
    render layout: false
  end
end
