// Voice notes: copies microphone audio off the audio thread in ~40 ms blocks.
// Loaded by app/components/voice-note.tsx with audioWorklet.addModule().
class VoiceTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(2048);
    this.at = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.at++] = ch[i];
        if (this.at === this.buf.length) {
          this.port.postMessage(this.buf);
          this.buf = new Float32Array(2048);
          this.at = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("voice-tap", VoiceTap);
