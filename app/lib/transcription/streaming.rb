module Transcription
  # Live streaming support shared by the Soniox and Deepgram adapters.
  #
  # The browser never sees a provider key: the adapter mints a short-lived
  # credential and the browser opens the provider WebSocket with it.
  #
  # OPENSCRIBE_STT_WS_OVERRIDE (development and test only, read from ENV and
  # never from settings or the API) points minting and the WebSocket at a local
  # mock such as scripts/mock-stt-ws.mjs:
  #
  #   OPENSCRIBE_STT_WS_OVERRIDE=http://127.0.0.1:3142
  #     Soniox mint   -> http://127.0.0.1:3142/soniox/v1/auth/temporary-api-key
  #     Soniox socket -> ws://127.0.0.1:3142/soniox/transcribe-websocket
  #     Deepgram mint -> http://127.0.0.1:3142/deepgram/v1/auth/grant
  #     Deepgram socket -> ws://127.0.0.1:3142/deepgram/v1/listen
  module Streaming
    OVERRIDE_ENV = "OPENSCRIBE_STT_WS_OVERRIDE".freeze
    SAMPLE_RATE = 16_000
    # How long a minted credential may be used to open the socket.
    TOKEN_TTL = 60
    KEEPALIVE_MS = 5_000

    # The mock origin, or nil. Ignored outside development and test.
    def self.override
      return nil unless Rails.env.local?

      value = ENV[OVERRIDE_ENV].to_s.strip.delete_suffix("/")
      value.match?(%r{\Ahttps?://[^/\s]+\z}) ? value : nil
    end

    # Origins the browser may connect to, for the CSP connect-src directive.
    def self.websocket_origins
      origins = %w[wss://stt-rt.soniox.com wss://api.deepgram.com]
      origins << override.sub(/\Ahttp/, "ws") if override
      origins
    end

    def self.http_base(default, mock_path)
      override ? "#{override}#{mock_path}" : default
    end

    def self.ws_base(default, mock_path)
      override ? "#{override.sub(/\Ahttp/, 'ws')}#{mock_path}" : default
    end
  end
end
