module Api
  class MeController < ApplicationController
    def show
      render json: { email: Current.user.email_address, hosted: Deployment.hosted? }
    end
  end
end
