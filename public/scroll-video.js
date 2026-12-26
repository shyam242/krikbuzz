const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const smoothstep = value => value * value * (3 - 2 * value);

export class ScrollVideo {
  constructor(video, loader, config) {
    this.video = video;
    this.loader = loader;
    this.config = config;
    this.duration = 0;
    this.progress = 0;
    this.targetTime = 0;
    this.currentTime = video.currentTime;
    this.lastSeekAt = 0;
    this.seekInFlight = false;
    this.loaded = false;
    this.failed = false;
    this.frame = 0;

    video.pause();
    this.onResize = () => {
      this.impactOrigin = this.getImpactOrigin(this.config.impactPoint);
      video.style.transformOrigin = this.impactOrigin;
    };
    this.onMetadata = () => {
      this.duration = Number.isFinite(video.duration) ? video.duration : 0;
      this.targetTime = this.duration * clamp(this.progress / this.config.videoEndProgress, 0, 1);
      this.currentTime = video.currentTime;
      this.onResize();
      video.pause();
    };
    this.onLoaded = () => {
      this.loaded = true;
      loader.classList.add("is-loaded");
      this.schedule();
    };
    this.onSeeked = () => {
      this.seekInFlight = false;
      this.currentTime = video.currentTime;
      this.schedule();
    };
    this.onError = () => {
      this.failed = true;
      loader.classList.add("has-error");
      loader.querySelector("span:last-child").textContent = "VIDEO UNAVAILABLE — SKIP INTRO";
      loader.classList.add("is-loaded");
      console.warn("The cinematic clip could not be loaded.");
    };
    video.addEventListener("loadedmetadata", this.onMetadata, { once: true });
    video.addEventListener("loadeddata", this.onLoaded, { once: true });
    video.addEventListener("seeked", this.onSeeked);
    video.addEventListener("error", this.onError, { once: true });
    window.addEventListener("resize", this.onResize, { passive: true });
    this.onResize();
    video.load();
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) this.onLoaded();
  }

  setProgress(progress) {
    const { videoEndProgress, approachEndProgress, videoApproachScale, revealStartProgress, revealEndProgress } = this.config;
    this.progress = progress;
    if (this.duration > 0) {
      this.targetTime = this.duration * clamp(progress / videoEndProgress, 0, 1);
    }

    const approach = smoothstep(clamp(
      (progress - videoEndProgress) / (approachEndProgress - videoEndProgress), 0, 1
    ));
    const fade = smoothstep(clamp(
      (progress - revealStartProgress) / (revealEndProgress - revealStartProgress), 0, 1
    ));
    this.video.style.transform = `scale(${1 + (videoApproachScale - 1) * approach})`;
    this.video.style.opacity = String(1 - fade);
    this.video.classList.toggle("is-zooming", approach > 0);
    this.video.classList.toggle("is-hidden", fade >= 1);
    this.schedule();
  }

  getImpactOrigin(point) {
    const { video } = this;
    const width = video.clientWidth;
    const height = video.clientHeight;
    if (!video.videoWidth || !video.videoHeight || !width || !height) {
      return `${point.x * 100}% ${point.y * 100}%`;
    }
    const fit = getComputedStyle(video).objectFit;
    const scale = fit === "contain"
      ? Math.min(width / video.videoWidth, height / video.videoHeight)
      : Math.max(width / video.videoWidth, height / video.videoHeight);
    const renderedWidth = video.videoWidth * scale;
    const renderedHeight = video.videoHeight * scale;
    const originX = (width - renderedWidth) / 2 + point.x * renderedWidth;
    const originY = (height - renderedHeight) / 2 + point.y * renderedHeight;
    return `${originX}px ${originY}px`;
  }

  tick() {
    this.frame = 0;
    if (this.failed || !this.loaded || !this.duration ||
        this.seekInFlight || this.video.seeking) return;

    const frameRate = this.config.seekFrameRate;
    const frameDuration = 1 / frameRate;
    const targetTime = clamp(
      Math.round(this.targetTime * frameRate) / frameRate,
      0,
      Math.max(0, this.duration - 0.001)
    );
    if (Math.abs(targetTime - this.video.currentTime) < frameDuration / 2) return;

    const now = performance.now();
    if (now - this.lastSeekAt < 1000 / frameRate) {
      this.schedule();
      return;
    }

    this.lastSeekAt = now;
    this.seekInFlight = true;
    try {
      this.video.currentTime = targetTime;
    } catch (error) {
      this.seekInFlight = false;
      console.warn("Cinematic frame seeking failed:", error);
    }
  }

  schedule() {
    if (!this.failed && this.loaded && !this.frame && !this.seekInFlight && !this.video.seeking) {
      this.frame = requestAnimationFrame(() => this.tick());
    }
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.video.removeEventListener("loadedmetadata", this.onMetadata);
    this.video.removeEventListener("loadeddata", this.onLoaded);
    this.video.removeEventListener("seeked", this.onSeeked);
    this.video.removeEventListener("error", this.onError);
    window.removeEventListener("resize", this.onResize);
    this.video.pause();
  }
}
