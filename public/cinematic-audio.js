const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export class CinematicAudio {
  constructor(stage, config, button, soundtrack, video) {
    this.stage = stage;
    this.config = config;
    this.button = button;
    this.soundtrack = soundtrack;
    this.video = video;
    this.AudioContext = window.AudioContext || window.webkitAudioContext;
    this.context = null;
    this.master = null;
    this.enabled = false;
    this.progress = 0;
    this.pendingSoundtrackTime = null;
    this.soundtrackFailed = false;
    this.pointer = { x: 0.5, y: 0.5 };
    this.playedCues = new Set();
    this.onPointerMove = this.onPointerMove.bind(this);
    this.onSoundtrackMetadata = this.onSoundtrackMetadata.bind(this);
    stage.addEventListener("pointermove", this.onPointerMove, { passive: true });
    soundtrack.volume = 0.48;
    soundtrack.addEventListener("loadedmetadata", this.onSoundtrackMetadata);

    if (!this.AudioContext) {
      button.disabled = true;
      button.title = "Audio is not supported in this browser";
    }
    this.updateButton();
  }

  onPointerMove(event) {
    const bounds = this.stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    this.pointer.x = clamp((event.clientX - bounds.left) / bounds.width, 0, 1);
    this.pointer.y = clamp((event.clientY - bounds.top) / bounds.height, 0, 1);
  }

  async toggle() {
    if (!this.AudioContext) return;
    try {
      if (!this.context) {
        this.context = new this.AudioContext();
        this.master = this.context.createGain();
        this.master.gain.value = 0.28;
        this.master.connect(this.context.destination);
      }
      if (this.enabled) {
        this.enabled = false;
        this.master.gain.setTargetAtTime(0, this.context.currentTime, 0.025);
        this.soundtrack.pause();
      } else {
        await this.context.resume();
        this.syncSoundtrack();
        this.playSoundtrack();
        this.enabled = true;
        this.master.gain.setTargetAtTime(1, this.context.currentTime, 0.035);
      }
      this.updateButton();
    } catch (error) {
      this.enabled = false;
      this.updateButton();
      console.warn("Cinematic audio could not be started.", error);
    }
  }

  updateButton() {
    this.button.textContent = this.enabled ? "SOUND ON" : "SOUND OFF";
    this.button.setAttribute("aria-pressed", String(this.enabled));
  }

  setProgress(progress) {
    const previous = this.progress;
    this.progress = progress;
    if (this.enabled && progress >= 1) {
      this.soundtrack.pause();
    } else if (this.enabled && progress < previous - 0.001) {
      this.soundtrack.pause();
      this.syncSoundtrack();
    } else if (this.enabled && progress > previous + 0.001 && this.soundtrack.paused) {
      this.syncSoundtrack();
      this.playSoundtrack();
    }
    for (const cue of this.config.soundCues) {
      if (progress < cue.at - 0.025) this.playedCues.delete(cue);
      if (this.enabled && previous < cue.at && progress >= cue.at && !this.playedCues.has(cue)) {
        this.playCue(cue);
        this.playedCues.add(cue);
      }
    }
  }

  syncSoundtrack() {
    const time = this.video.currentTime;
    if (Number.isFinite(this.soundtrack.duration)) {
      this.soundtrack.currentTime = clamp(time, 0, Math.max(0, this.soundtrack.duration - 0.01));
      this.pendingSoundtrackTime = null;
    } else this.pendingSoundtrackTime = time;
  }

  onSoundtrackMetadata() {
    if (this.pendingSoundtrackTime !== null) this.syncSoundtrack();
  }

  playSoundtrack() {
    if (this.soundtrackFailed || this.soundtrack.ended) return;
    this.soundtrack.play().catch(error => {
      this.soundtrackFailed = true;
      console.warn("Cinematic soundtrack could not be played.", error);
    });
  }

  playCue(cue) {
    if (!this.context || this.context.state !== "running") return;
    const now = this.context.currentTime;
    const duration = cue.duration;
    const pitch = 1 + (0.5 - this.pointer.y) * 0.08;
    const panner = this.context.createStereoPanner();
    panner.pan.value = (this.pointer.x * 2 - 1) * 0.72;
    panner.connect(this.master);

    const oscillator = this.context.createOscillator();
    const toneGain = this.context.createGain();
    const toneFilter = this.context.createBiquadFilter();
    oscillator.type = cue.kind === "impact" ? "triangle" : cue.kind === "sweep" ? "sawtooth" : "sine";
    oscillator.frequency.setValueAtTime(cue.frequency * pitch, now);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, cue.endFrequency * pitch), now + duration);
    toneFilter.type = "lowpass";
    toneFilter.frequency.setValueAtTime(cue.filter, now);
    toneGain.gain.setValueAtTime(0.0001, now);
    toneGain.gain.setTargetAtTime(cue.gain, now, 0.025);
    toneGain.gain.setTargetAtTime(0.0001, now + duration * 0.45, duration * 0.18);
    oscillator.connect(toneFilter).connect(toneGain).connect(panner);
    oscillator.start(now);
    oscillator.stop(now + duration + 0.08);

    const buffer = this.context.createBuffer(
      1,
      Math.ceil(this.context.sampleRate * duration),
      this.context.sampleRate
    );
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < channel.length; index++) {
      channel[index] = (Math.random() * 2 - 1) * (1 - index / channel.length);
    }
    const noise = this.context.createBufferSource();
    const noiseFilter = this.context.createBiquadFilter();
    const noiseGain = this.context.createGain();
    noise.buffer = buffer;
    noiseFilter.type = cue.kind === "impact" ? "lowpass" : "highpass";
    noiseFilter.frequency.setValueAtTime(cue.kind === "impact" ? 620 : cue.filter, now);
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.setTargetAtTime(cue.gain * (cue.kind === "shatter" ? 0.42 : 0.26), now, 0.012);
    noiseGain.gain.setTargetAtTime(0.0001, now + duration * 0.24, duration * 0.12);
    noise.connect(noiseFilter).connect(noiseGain).connect(panner);
    noise.start(now);
    noise.stop(now + duration);

    if (cue.kind === "shatter") {
      for (let index = 0; index < 4; index++) {
        const chime = this.context.createOscillator();
        const chimeGain = this.context.createGain();
        const start = now + index * 0.055;
        chime.type = "sine";
        chime.frequency.setValueAtTime(cue.frequency * (1.35 + index * 0.38) * pitch, start);
        chime.frequency.exponentialRampToValueAtTime(cue.endFrequency * pitch, start + duration * 0.55);
        chimeGain.gain.setValueAtTime(0.0001, start);
        chimeGain.gain.setTargetAtTime(cue.gain * 0.13, start, 0.012);
        chimeGain.gain.setTargetAtTime(0.0001, start + duration * 0.2, duration * 0.1);
        chime.connect(chimeGain).connect(panner);
        chime.start(start);
        chime.stop(start + duration * 0.6);
      }
    }
  }

  dispose() {
    this.stage.removeEventListener("pointermove", this.onPointerMove);
    this.soundtrack.removeEventListener("loadedmetadata", this.onSoundtrackMetadata);
    this.soundtrack.pause();
    if (this.context && this.context.state !== "closed") this.context.close();
  }
}
