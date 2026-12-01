class PagesController < ApplicationController
  def landing
    render layout: false
  end

  def app
    render layout: false
  end
end
