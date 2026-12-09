// Voice notes: copies microphone audio off the audio thread in ~40 ms blocks.
// Loaded by app/components/voice-note.tsx with audioWorklet.addModule().
// On "flush" it sends whatever it holds (so the last syllable isn't lost), then "flushed".
class VoiceTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(2048);
    this.at = 0;
    this.port.onmessage = (e) => {
      if (e.data !== "flush") return;
      if (this.at) this.port.postMessage(this.buf.slice(0, this.at));
      this.at = 0;
      this.port.postMessage("flushed");
    };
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
