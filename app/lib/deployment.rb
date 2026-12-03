# Deployment mode flags read from the environment at call time.
module Deployment
  module_function

  # HOSTED=true marks a public, multi-tenant instance (for example
  # openscribe.scribemd.ai): local-network providers are disabled.
  def hosted?
    ENV["HOSTED"].to_s.strip.downcase == "true"
  end
end
