# Shared setup for the server-rendered sign-up and log-in pages.
module AuthPage
  extend ActiveSupport::Concern

  included do
    layout "auth"

    content_security_policy do |policy|
      policy.default_src :none
      policy.base_uri :none
      policy.frame_ancestors :none
      policy.form_action :self
      policy.style_src :self, "https://fonts.googleapis.com"
      policy.font_src "https://fonts.gstatic.com"
      policy.img_src :self, :data
      policy.script_src :none
      policy.connect_src :none
    end
  end
end
