require "ipaddr"
require "net/http"
require "socket"
require "uri"

# Checks user-supplied base URLs (OpenAI-compatible chat, Ollama, and
# speech-to-text endpoints) and pins outgoing connections to the vetted
# address.
#
# On hosted instances (HOSTED=true) every address a host resolves to must be
# public. The vetted addresses are then pinned for the duration of the call:
# both RubyLLM's Faraday adapter (PinnedNetHttp) and the speech-to-text
# adapters connect to the pinned address, while TLS SNI and the Host header
# still use the hostname. That closes the DNS-rebinding window between
# validation and connection.
module NetworkGuard
  PINS_KEY = :openscribe_pinned_hosts

  # Addresses a hosted instance must never connect to on a user's behalf.
  BLOCKED_NETWORKS = %w[
    0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12
    192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4 255.255.255.255/32
    ::/96 ::ffff:0:0/96 64:ff9b::/96 fc00::/7 fe80::/10 fec0::/10 ff00::/8
  ].map { |range| IPAddr.new(range) }.freeze

  NETWORK_ERRORS = [
    SocketError, Net::OpenTimeout, Net::ReadTimeout, Net::WriteTimeout,
    SystemCallError, EOFError, OpenSSL::SSL::SSLError, Net::HTTPBadResponse
  ].freeze

  # Syntax only: scheme, host, no credentials, query or fragment.
  def self.validate_base_url_format!(base_url)
    uri = URI.parse(base_url.to_s)
    return uri if uri.is_a?(URI::HTTP) && uri.host.present? && !uri.userinfo && !uri.query && !uri.fragment

    raise ProviderError, "Enter an HTTP or HTTPS base URL without credentials, query parameters, or a fragment."
  rescue URI::InvalidURIError
    raise ProviderError, "Enter a valid HTTP or HTTPS base URL."
  end

  # Syntax check, plus (on hosted instances) the SSRF guard. Returns the
  # vetted addresses (empty when self-hosted or trusted) so the caller can
  # pin the connection to one of them. trusted: true skips the network check
  # for URLs an administrator set through the environment.
  def self.validate_base_url!(base_url, trusted: false)
    uri = validate_base_url_format!(base_url)
    return [] if trusted || !Deployment.hosted?

    public_addresses_for!(uri.hostname)
  end

  def self.public_addresses_for!(host)
    addresses = resolve_host(host)
    raise ProviderError, "Could not resolve #{host}." if addresses.empty?
    if addresses.any? { |address| blocked_address?(address) }
      raise ProviderError, "That base URL points to a private or local network address. " \
                           "Use a public HTTPS endpoint, or self-host OpenScribe to reach local models."
    end
    addresses
  end

  def self.resolve_host(host)
    host = host.to_s.delete_prefix("[").delete_suffix("]")
    return [IPAddr.new(host).to_s] if ip_literal?(host)

    Addrinfo.getaddrinfo(host, nil, nil, :STREAM).map(&:ip_address).uniq
  rescue SocketError, IPAddr::InvalidAddressError
    []
  end

  def self.ip_literal?(host)
    IPAddr.new(host)
    true
  rescue IPAddr::InvalidAddressError
    false
  end

  def self.blocked_address?(address)
    ip = IPAddr.new(address.to_s.sub(/%.*\z/, ""))
    ip = ip.native if ip.ipv6? && ip.ipv4_mapped?
    BLOCKED_NETWORKS.any? { |range| range.family == ip.family && range.include?(ip) }
  rescue IPAddr::InvalidAddressError
    true
  end

  # Runs the block with base_url's host pinned to the first vetted address.
  # Fiber storage is inherited by threads and fibers started in the block
  # and never leaks into other requests.
  def self.with_pin(base_url, addresses)
    return yield if base_url.blank? || addresses.blank?

    host = URI.parse(base_url).hostname
    previous = Fiber[PINS_KEY]
    Fiber[PINS_KEY] = (previous || {}).merge(host => addresses.first).freeze
    begin
      yield
    ensure
      Fiber[PINS_KEY] = previous
    end
  end

  def self.pinned_address_for(host)
    Fiber[PINS_KEY]&.[](host.to_s)
  end

  # Net::HTTP never follows redirects on its own, so a vetted host cannot
  # bounce a request to a private address.
  def self.http_start(uri, open_timeout: 15, read_timeout: 300)
    http = Net::HTTP.new(uri.hostname, uri.port, nil)
    pinned = pinned_address_for(uri.hostname)
    http.ipaddr = pinned if pinned
    http.use_ssl = uri.scheme == "https"
    http.open_timeout = open_timeout
    http.read_timeout = read_timeout
    http.start { |connection| yield connection }
  rescue *NETWORK_ERRORS
    raise ProviderError, "Could not reach #{uri.host}:#{uri.port}."
  end
end
