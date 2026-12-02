namespace :openscribe do
  namespace :models do
    desc "Refresh the chat model list from RubyLLM's published registry and configured providers"
    task refresh: :environment do
      file = RubyLLM.config.model_registry_file
      # Provider discovery uses server-side keys only. Pass them for this run,
      # e.g. OPENAI_API_KEY=... OLLAMA_API_BASE=http://localhost:11434/v1 bin/rails openscribe:models:refresh
      RubyLLM.configure do |config|
        LlmCatalog::PROVIDERS.each_value do |spec|
          [spec["key_option"], spec["base_option"]].compact.each do |option|
            value = ENV[option.to_s.upcase].presence
            config.public_send("#{option}=", value) if value
          end
        end
      end

      models = RubyLLM.models.refresh(remote_only: ENV["OLLAMA_API_BASE"].blank?)
      RubyLLM.models.save_to_json(file)
      counts = LlmCatalog.provider_keys.map { |key| "#{key}: #{LlmCatalog.models(key).size}" }
      puts "Saved #{models.all.size} models to #{file}"
      puts "Note models per provider: #{counts.join(', ')}"
    end
  end
end
