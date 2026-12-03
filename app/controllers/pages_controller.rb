class PagesController < ApplicationController
  allow_unauthenticated_access only: :landing

  content_security_policy(only: :app) do |policy|
    policy.default_src :none
    policy.base_uri :none
    policy.frame_ancestors :none
    policy.form_action :self
    development = Rails.env.development?
    policy.script_src :self, *(development ? ["http://localhost:3101"] : [])
    policy.style_src :self, "https://fonts.googleapis.com"
    policy.font_src "https://fonts.gstatic.com"
    policy.img_src :self, :data
    # Live transcription streams audio from the browser to Soniox.
    policy.connect_src :self, Transcription::Soniox::LIVE_URL.sub(%r{/[^/]*\z}, ""),
                       *(development ? ["http://localhost:3101", "ws://localhost:3101"] : [])
  end

  def landing
    render layout: false
  end

  def app
    render layout: false
  end

  # Old workspace URL (/app, /app?visit=<integer id>).
  def legacy_app
    visit = Current.user.visits.find_by(id: params[:visit]) if params[:visit].to_s.match?(/\A\d+\z/)
    redirect_to visit ? visit_path(visit) : visits_path, status: :moved_permanently
  end
end
