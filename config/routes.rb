Rails.application.routes.draw do
  root "pages#landing"

  # The React workspace. /visits/:id deep-links a visit by its UUID.
  get "visits", to: "pages#app", as: :visits
  get "visits/:id", to: "pages#app", as: :visit
  get "app", to: "pages#legacy_app"

  get "signup", to: "registrations#new", as: :signup
  post "signup", to: "registrations#create"
  get "login", to: "sessions#new", as: :login
  post "login", to: "sessions#create"
  delete "logout", to: "sessions#destroy", as: :logout
  post "logout", to: "sessions#destroy"

  namespace :api, defaults: { format: :json } do
    get "me", to: "me#show"
    resources :visits, except: %i[new edit] do
      # Writes (or rewrites) the visit's note, streamed as Server-Sent Events.
      post :note, on: :member, action: :generate
      # Appends a recorded audio segment to the visit's transcript.
      resources :transcriptions, only: :create
      # Streams audio straight to the provider; text comes back here.
      resources :live_transcriptions, only: %i[create update]
    end
    resources :patients, only: %i[index show create update]
    resource :settings, only: %i[show update], controller: "settings" do
      post :test, on: :collection
    end
    resources :transcriptions, only: :create
    resources :note_templates, only: %i[index show create update destroy] do
      post :draft, on: :collection
    end
    get "catalog", to: "catalog#show"
  end

  # Health check required by some deployments.
  get "up" => "rails/health#show", as: :rails_health_check
end
