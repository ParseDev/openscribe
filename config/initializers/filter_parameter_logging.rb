# Be sure to restart your server when you modify this file.

# Configure parameters to be partially matched (e.g. passw matches password) and filtered from the log file.
# Use this to limit dissemination of sensitive information.
# See the ActiveSupport::ParameterFilter documentation for supported notations and behaviors.
Rails.application.config.filter_parameters += [
  :passw, :email, :secret, :token, :_key, :crypt, :salt, :certificate, :otp, :ssn, :cvv, :cvc,
  # Settings share the value column. Prepared statements keep these values in filterable SQL binds.
  /\Avalue\z/, :base_url, :patient_name, :provider_name, :transcript, :markdown, /\Anote\z/, /\Aq\z/
]
