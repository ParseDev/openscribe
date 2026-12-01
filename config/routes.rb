Rails.application.routes.draw do
  root "pages#landing"
  get "app", to: "pages#app"

  namespace :api, defaults: { format: :json } do
    resources :visits, except: %i[new edit] do
      member { post :generate }
    end
    resource :settings, only: %i[show update], controller: "settings" do
      post :test, on: :collection
    end
    resources :transcriptions, only: :create
    post "transcribe", to: "transcriptions#create"
    get "catalog", to: "catalog#show"
  end

  # Health check required by some deployments.
  get "up" => "rails/health#show", as: :rails_health_check
end
