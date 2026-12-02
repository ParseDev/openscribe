# Base class for every error a provider call (chat or speech to text) can
# raise. Messages are safe to show to the user: they never include upstream
# response bodies, which can echo credentials or visit data.
class ProviderError < StandardError; end
