/* Clap finder, same rules as the Android app.
   A clap is a sudden, loud, high-pitched burst that dies away fast.
   Two claps 120 to 800 ms apart = "double". */
class ClapDetector extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sens = 1;
    this.enabled = true;
    this.busyUntil = 0; // seconds, AudioContext clock
    this.win = Math.round(sampleRate * 0.01); // 10 ms
    const rc = 1 / (2 * Math.PI * 800), dt = 1 / sampleRate;
    this.a = rc / (rc + dt); // ~800 Hz high-pass, drops bag and pad thumps
    this.hpX = 0; this.hpY = 0;
    this.sum = 0; this.peak = 0; this.n = 0;
    this.clock = 0; // ms
    this.bg = 0.002; this.prev = 0;
    this.cand = -1; this.candPeak = 0; this.candAt = 0; this.quietUntil = 0;
    this.lastClap = -10000; this.waiting = false; this.cooldown = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d.sensitivity !== undefined) this.sens = d.sensitivity;
      if (d.enabled !== undefined) this.enabled = d.enabled;
      if (d.busyUntil !== undefined) this.busyUntil = Math.max(this.busyUntil, d.busyUntil);
    };
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const x = ch[i];
      const y = this.a * (this.hpY + x - this.hpX);
      this.hpX = x; this.hpY = y;
      this.sum += y * y;
      const ay = Math.abs(y);
      if (ay > this.peak) this.peak = ay;
      if (++this.n >= this.win) {
        this.window(Math.sqrt(this.sum / this.n), this.peak);
        this.sum = 0; this.peak = 0; this.n = 0;
      }
    }
    return true;
  }

  window(rms, peak) {
    this.clock += 10;
    const ignore = !this.enabled || currentTime < this.busyUntil;
    if (ignore) {
      this.cand = -1; this.waiting = false; this.quietUntil = this.clock + 150;
      this.bg = Math.max(0.0015, this.bg * 0.98 + rms * 0.02);
      this.prev = rms;
      return;
    }
    const s = Math.min(2, Math.max(0, this.sens));
    const minPeak = [0.30, 0.18, 0.10][s], ratio = [10, 7, 5][s];
    if (this.cand >= 0) {
      this.cand++;
      if (rms > this.candPeak) this.candPeak = rms;
      if (rms < this.candPeak * 0.3) {
        this.cand = -1; this.quietUntil = this.clock + 60; this.clap(this.candAt);
      } else if (this.cand > 12) {
        this.cand = -1; this.quietUntil = this.clock + 300; // talking or music, not a clap
      }
    } else if (this.clock >= this.quietUntil && peak > minPeak && rms > this.bg * ratio && rms > this.prev * 2.5) {
      this.cand = 0; this.candPeak = rms; this.candAt = this.clock;
    } else {
      this.bg = Math.max(0.0015, this.bg * 0.98 + rms * 0.02);
    }
    this.prev = rms;
  }

  clap(at) {
    if (at < this.cooldown) return;
    const gap = at - this.lastClap;
    if (this.waiting && gap >= 120 && gap <= 800) {
      this.waiting = false; this.cooldown = at + 1200;
      this.port.postMessage("double");
    } else {
      this.waiting = true; this.lastClap = at;
    }
  }
}
registerProcessor("clap-detector", ClapDetector);
