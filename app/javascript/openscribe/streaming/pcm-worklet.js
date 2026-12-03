// AudioWorklet that turns the microphone into 16 kHz mono PCM16 frames for
// live speech-to-text. The context runs at the device rate (usually 48 kHz),
// so samples are averaged down to the target rate, then posted to the main
// thread in ~100 ms Int16 buffers (transferred, not copied).
//
// The main thread can post { type: "flush" } to get the partial buffer.
class PcmWorklet extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const target = options?.processorOptions?.targetRate || 16000;
    this.ratio = sampleRate / target;
    this.frameSize = Math.round(target / 10);
    this.buffer = new Int16Array(this.frameSize);
    this.filled = 0;
    this.acc = 0;
    this.accCount = 0;
    this.pos = 0;
    this.port.onmessage = (event) => {
      if (event.data?.type === "flush") this.flush();
    };
  }

  flush() {
    if (this.filled === 0) return;
    const out = this.buffer.slice(0, this.filled);
    this.port.postMessage(out.buffer, [ out.buffer ]);
    this.filled = 0;
  }

  push(value) {
    const clamped = Math.max(-1, Math.min(1, value));
    this.buffer[this.filled] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    this.filled += 1;
    if (this.filled === this.frameSize) {
      this.port.postMessage(this.buffer.buffer, [ this.buffer.buffer ]);
      this.buffer = new Int16Array(this.frameSize);
      this.filled = 0;
    }
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const length = channels[0].length;
    for (let i = 0; i < length; i += 1) {
      let sample = 0;
      for (let c = 0; c < channels.length; c += 1) sample += channels[c][i];
      this.acc += sample / channels.length;
      this.accCount += 1;
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        this.push(this.acc / this.accCount);
        this.acc = 0;
        this.accCount = 0;
      }
    }
    return true;
  }
}

registerProcessor("openscribe-pcm", PcmWorklet);
