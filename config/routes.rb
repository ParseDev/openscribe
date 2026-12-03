Rails.application.routes.draw do
  root "pages#landing"
  get "app", to: "pages#app"

  get "signup", to: "registrations#new", as: :signup
  post "signup", to: "registrations#create"
  get "login", to: "sessions#new", as: :login
  post "login", to: "sessions#create"
  delete "logout", to: "sessions#destroy", as: :logout
  post "logout", to: "sessions#destroy"

  namespace :api, defaults: { format: :json } do
    get "me", to: "me#show"
    resources :visits, except: %i[new edit] do
      member { post :generate }
    end
    resources :patients, only: %i[index create update]
    resource :settings, only: %i[show update], controller: "settings" do
      post :test, on: :collection
    end
    resources :transcriptions, only: :create
    resources :note_templates, only: %i[index show create update destroy] do
      post :draft, on: :collection
    end
    post "transcribe", to: "transcriptions#create"
    get "catalog", to: "catalog#show"
  end

  # Health check required by some deployments.
  get "up" => "rails/health#show", as: :rails_health_check
end
