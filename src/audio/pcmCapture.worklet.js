class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const settings = (options && options.processorOptions) || {};
    const hop = settings.hop | 0;
    const speechRate = settings.speechRate | 0;
    this.hop = hop >= 256 && hop <= 8192 ? hop : 2048;
    this.speechRate = speechRate >= 8000 && speechRate <= 48000 ? speechRate : 16000;
    this.pending = new Float32Array(this.hop);
    this.filled = 0;
  }

  process(inputs, outputs) {
    const rendered = outputs || [];
    for (let outIndex = 0; outIndex < rendered.length; outIndex += 1) {
      const channels = rendered[outIndex];
      if (!channels) continue;
      for (let channelIndex = 0; channelIndex < channels.length; channelIndex += 1) {
        const channel = channels[channelIndex];
        if (channel) channel.fill(0);
      }
    }

    const input = inputs[0] && inputs[0][0];
    if (!input || input.length === 0) return true;
    let offset = 0;
    while (offset < input.length) {
      const count = Math.min(this.hop - this.filled, input.length - offset);
      this.pending.set(input.subarray(offset, offset + count), this.filled);
      this.filled += count;
      offset += count;
      if (this.filled === this.hop) this.emit();
    }
    return true;
  }

  emit() {
    const music = new Float32Array(this.pending);
    const speech = downsample(music, sampleRate, this.speechRate);
    let mean = 0;
    for (let index = 0; index < music.length; index += 1) mean += music[index];
    mean /= music.length;
    let sum = 0;
    for (let index = 0; index < music.length; index += 1) {
      const centered = music[index] - mean;
      sum += centered * centered;
    }
    const rms = Math.sqrt(sum / music.length);
    this.port.postMessage(
      {
        music,
        speech,
        sampleRate,
        speechRate: this.speechRate,
        rms,
        capturedAt: currentTime,
      },
      [music.buffer, speech.buffer],
    );
    this.filled = 0;
  }
}

function downsample(input, fromRate, toRate) {
  if (!(toRate > 0) || !(fromRate > 0) || fromRate === toRate) return new Float32Array(input);
  const outLength = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const output = new Float32Array(outLength);
  const ratio = fromRate / toRate;
  const half = ratio * 0.5;
  for (let index = 0; index < outLength; index += 1) {
    const center = (index + 0.5) * ratio;
    let start = Math.floor(center - half);
    let end = Math.floor(center + half);
    if (start < 0) start = 0;
    if (end > input.length) end = input.length;
    if (end <= start) {
      const nearest = Math.min(input.length - 1, Math.max(0, Math.floor(center)));
      output[index] = input[nearest];
      continue;
    }
    let acc = 0;
    for (let cursor = start; cursor < end; cursor += 1) acc += input[cursor];
    output[index] = acc / (end - start);
  }
  return output;
}

registerProcessor('chordify-pcm-capture', PcmCaptureProcessor);
