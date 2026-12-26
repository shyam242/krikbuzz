import { gsap } from "/vendor/gsap/index.js";
import ScrollTrigger from "/vendor/gsap/ScrollTrigger.js";
import { cinematicConfig } from "./cinematic-config.js?v=19";
import { DashboardReveal } from "./dashboard-reveal.js?v=19";
import { ScrollVideo } from "./scroll-video.js?v=19";
import { CinematicAudio } from "./cinematic-audio.js?v=19";

gsap.registerPlugin(ScrollTrigger);

export class CinematicIntro {
  constructor({ section, stage, video, canvas, loader, skipButton, soundButton, flash, title }, config = cinematicConfig) {
    this.section = section;
    this.stage = stage;
    this.video = video;
    this.canvas = canvas;
    this.loader = loader;
    this.skipButton = skipButton;
    this.soundButton = soundButton;
    this.flash = flash;
    this.title = title;
    this.titleLetters = [...title.querySelectorAll(".cinematic-title-letter")];
    this.activeTitleLetter = null;
    this.pointer = { x: 0, y: 0 };
    this.pointerFrame = 0;
    this.onPointerMove = event => {
      this.pointer.x = event.clientX;
      this.pointer.y = event.clientY;
      if (this.pointerFrame) return;
      this.pointerFrame = window.requestAnimationFrame(() => {
        this.pointerFrame = 0;
        this.updateTitleLetters();
      });
    };
    this.onPointerOut = event => {
      if (!event.relatedTarget) this.resetTitleLetters();
    };
    this.artwork = stage.querySelector(".cinematic-artwork");
    this.beat = {
      container: stage.querySelector(".cinematic-beat"),
      label: stage.querySelector("#cinematic-beat-label"),
      title: stage.querySelector("#cinematic-beat-title")
    };
    this.config = config;
    this.body = document.body;
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.scrollVideo = new ScrollVideo(video, loader, config);
    this.audio = new CinematicAudio(
      stage,
      config,
      soundButton,
      document.querySelector("#cinematic-score"),
      video
    );
    this.dashboard = new DashboardReveal(this.body, config);
    this.glass = null;
    this.glassClass = null;
    this.glassLoadPromise = null;
    this.glassFailed = false;
    this.disposed = false;
    this.currentProgress = 0;
    this.glassRequested = false;
    this.currentBeat = -1;
    this.headerHeight = 0;
    this.start();
  }

  sizeSection() {
    const width = document.documentElement.clientWidth;
    this.section.style.setProperty("--experience-width", `${width}px`);
    this.section.style.setProperty("--experience-half-width", `${width / 2}px`);
    this.headerHeight = this.body.querySelector(".topbar")?.getBoundingClientRect().height
      || (window.innerWidth <= 760 ? 62 : 72);
    this.updateControlsPosition(this.currentProgress);
  }

  updateControlsPosition(progress) {
    const scrollDistance = window.innerHeight * this.config.scrollDistanceVh / 100;
    const top = progress * scrollDistance > this.headerHeight - 8
      ? 16
      : this.headerHeight + 12;
    this.stage.style.setProperty("--intro-controls-top", `${top}px`);
  }

  updateTitleLetters() {
    const activeLetter = this.titleLetters.find(letter => {
      const rect = letter.getBoundingClientRect();
      return this.pointer.x >= rect.left && this.pointer.x <= rect.right &&
        this.pointer.y >= rect.top && this.pointer.y <= rect.bottom;
    }) || null;
    if (this.activeTitleLetter && this.activeTitleLetter !== activeLetter) {
      this.resetTitleLetter(this.activeTitleLetter);
    }
    this.activeTitleLetter = activeLetter;
    if (!activeLetter) return;

    const index = this.titleLetters.indexOf(activeLetter);
    const rect = activeLetter.getBoundingClientRect();
    const offsetX = (this.pointer.x - (rect.left + rect.width / 2)) / (rect.width / 2);
    const offsetY = (this.pointer.y - (rect.top + rect.height / 2)) / (rect.height / 2);
    const variation = 0.82 + (index % 4) * 0.08;
    const hues = [38, 8, 48, 180, 28, 350, 195, 42];
    activeLetter.style.setProperty("--cursor-x", `${offsetX * 14 * variation}px`);
    activeLetter.style.setProperty("--cursor-y", `${(-7 + offsetY * 5) * variation}px`);
    activeLetter.style.setProperty(
      "--cursor-rotate",
      `${offsetX * (index % 2 ? -12 : 12)}deg`
    );
    activeLetter.style.setProperty("--cursor-scale", "1.1");
    activeLetter.style.setProperty("--cursor-glow", "12px");
    activeLetter.style.setProperty("--cursor-hue", String(hues[index % hues.length]));
  }

  resetTitleLetter(letter) {
    letter.style.setProperty("--cursor-x", "0px");
    letter.style.setProperty("--cursor-y", "0px");
    letter.style.setProperty("--cursor-rotate", "0deg");
    letter.style.setProperty("--cursor-scale", "1");
    letter.style.setProperty("--cursor-glow", "0px");
  }

  resetTitleLetters() {
    if (this.pointerFrame) window.cancelAnimationFrame(this.pointerFrame);
    this.pointerFrame = 0;
    this.titleLetters.forEach(letter => this.resetTitleLetter(letter));
    this.activeTitleLetter = null;
  }

  async loadGlass() {
    if (this.glassRequested || this.reducedMotion) return this.glassLoadPromise;
    this.glassRequested = true;
    this.glassLoadPromise = import("./glass-fracture.js?v=19").then(({ GlassFracture }) => {
      this.glassClass = GlassFracture;
      this.createGlass();
    }).catch(error => {
      this.glassFailed = true;
      this.body.classList.add("three-unavailable");
      console.warn("WebGL glass is unavailable; using the lightweight transition.", error);
    });
    return this.glassLoadPromise;
  }

  createGlass() {
    if (this.disposed || this.glassFailed || this.glass || !this.glassClass ||
        this.currentProgress < this.config.glassActivationProgress) return;
    try {
      this.glass = new this.glassClass(this.canvas, this.video, this.config);
      this.glass.setProgress(this.currentProgress);
      if (this.currentProgress >= 1) this.glass.release();
    } catch (error) {
      this.glassFailed = true;
      this.body.classList.add("three-unavailable");
      console.warn("WebGL glass is unavailable; using the lightweight transition.", error);
    }
  }

  applyProgress(progress) {
    this.currentProgress = progress;
    if (!this.glassRequested && progress >= this.config.glassLoadProgress) this.loadGlass();
    if (!this.glass && this.glassClass) this.createGlass();
    this.updateControlsPosition(progress);
    this.scrollVideo.setProgress(progress);
    this.audio.setProgress(progress);
    if (this.artwork) {
      const dissolve = Math.max(0, Math.min(1, (progress - 0.82) / 0.14));
      this.artwork.style.opacity = String(1 - dissolve);
      this.artwork.style.transform = `scale(${1.015 + progress * 0.04})`;
    }
    if (this.glass) this.glass.setProgress(progress);
    else {
      const fracture = (progress - this.config.impactStartProgress)
        / (this.config.explosionEndProgress - this.config.impactStartProgress);
      this.stage.style.setProperty("--fallback-fracture", String(
        progress < this.config.impactStartProgress ? 0 : 1 - Math.min(1, fracture)
      ));
    }
    this.dashboard.setProgress(progress);
    this.body.classList.toggle("experience-active", progress < 1);
    this.stage.style.setProperty("--scroll-cue-opacity", String(1 - Math.min(1, progress * 8)));
    const logoEntry = Math.max(0, Math.min(1,
      (progress - this.config.logoStartProgress)
      / (this.config.logoPeakProgress - this.config.logoStartProgress)
    ));
    const logoExit = Math.max(0, Math.min(1,
      (progress - this.config.logoFadeStartProgress)
      / (this.config.logoEndProgress - this.config.logoFadeStartProgress)
    ));
    const easedLogoEntry = logoEntry * logoEntry * (3 - 2 * logoEntry);
    const easedLogoExit = logoExit * logoExit * (3 - 2 * logoExit);
    const introLogoOpacity = Math.max(0, 1 - progress / this.config.introLogoFadeProgress);
    const logoOpacity = Math.max(introLogoOpacity, logoEntry * (1 - easedLogoExit));
    const logoScale = introLogoOpacity > 0
      ? 1 + Math.min(1, progress / (this.config.introLogoFadeProgress * 0.25)) * 0.08
      : 0.28 + 0.72 * easedLogoEntry + 0.18 * easedLogoExit;
    const logoLift = introLogoOpacity > 0 ? 0 : (1 - easedLogoEntry) * 6 - easedLogoExit * 4;
    const logoBlur = introLogoOpacity > 0 ? 0 : (1 - easedLogoEntry) * 5 + easedLogoExit * 0.5;
    this.title.style.setProperty("--brand-zoom-opacity", String(logoOpacity));
    this.title.style.setProperty("--brand-zoom-scale", String(logoScale));
    this.title.style.setProperty("--brand-zoom-y", `${logoLift}px`);
    this.title.style.setProperty("--brand-blur", `${logoBlur}px`);
    const beatIndex = this.config.storyBeats.reduce(
      (active, beat, index) => progress >= beat.at ? index : active,
      -1
    );
    if (beatIndex !== this.currentBeat && beatIndex >= 0) {
      const beat = this.config.storyBeats[beatIndex];
      this.beat.label.textContent = beat.label;
      this.beat.title.textContent = beat.title;
      this.currentBeat = beatIndex;
    } else if (beatIndex < 0 && this.currentBeat !== -1) {
      this.beat.label.textContent = "";
      this.beat.title.textContent = "";
      this.currentBeat = -1;
    }
    const beatFade = Math.max(0, 1 - Math.max(0, Math.min(1, (progress - 0.72) / 0.14)));
    this.beat.container.style.opacity = String(beatFade);
    if (this.flash) {
      const intensity = Math.max(0, 1 - Math.abs(progress - (this.config.impactStartProgress + this.config.impactEndProgress) / 2) / 0.019) * 0.58;
      this.stage.style.setProperty("--impact-flash", String(intensity));
    }
  }

  skipToDashboard(behavior) {
    const matchDashboard = document.querySelector("#live-match");
    if (this.artwork) this.artwork.style.opacity = "0";
    this.dashboard.finish();
    this.body.classList.remove("experience-active");
    matchDashboard.scrollIntoView({ behavior, block: "start" });
  }

  start() {
    this.sizeSection();
    this.applyProgress(0);
    if (!this.reducedMotion) {
      window.addEventListener("pointermove", this.onPointerMove, { passive: true });
      window.addEventListener("pointerout", this.onPointerOut);
    }
    this.onSoundClick = () => this.audio.toggle();
    this.soundButton.addEventListener("click", this.onSoundClick);
    this.onResize = () => {
      this.sizeSection();
      if (this.scrollTrigger) ScrollTrigger.refresh();
    };
    window.addEventListener("resize", this.onResize, { passive: true });

    if (this.reducedMotion) {
      this.section.classList.add("cinematic-reduced-motion");
      this.scrollVideo.setProgress(0);
      this.title.style.setProperty("--brand-zoom-opacity", "1");
      this.title.style.setProperty("--brand-zoom-scale", "1");
      this.title.style.setProperty("--brand-zoom-y", "0px");
      this.title.style.setProperty("--brand-blur", "0px");
      this.skipButton.addEventListener("click", () => this.skipToDashboard("auto"));
    } else {
      const timeline = gsap.timeline({
        scrollTrigger: {
          trigger: this.section,
          pin: this.section,
          start: "top top",
          end: () => `+=${window.innerHeight * this.config.scrollDistanceVh / 100}`,
          scrub: 0.2,
          anticipatePin: 1,
          invalidateOnRefresh: true,
          onEnter: () => this.body.classList.add("experience-active"),
          onEnterBack: () => {
            if (this.glass) this.glass.restore();
            this.body.classList.add("experience-active");
          },
          onLeave: () => {
            if (this.glass) this.glass.release();
            this.skipToDashboard("smooth");
          },
          onLeaveBack: () => {
            this.dashboard.finish();
            if (this.glass) this.glass.release();
            this.body.classList.remove("experience-active");
          }
        }
      });
      this.scrollTrigger = timeline.scrollTrigger;

      timeline.to({ progress: 0 }, {
        progress: 1,
        duration: 1,
        ease: "none",
        onUpdate: () => this.applyProgress(timeline.progress())
      });

      this.skipButton.addEventListener("click", () => this.skipToDashboard("smooth"));
      ScrollTrigger.refresh();
    }

    this.onPageHide = () => this.dispose();
    window.addEventListener("pagehide", this.onPageHide, { once: true });
  }

  dispose() {
    this.disposed = true;
    this.scrollVideo.dispose();
    this.audio.dispose();
    this.soundButton.removeEventListener("click", this.onSoundClick);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerout", this.onPointerOut);
    this.resetTitleLetters();
    if (this.glass) this.glass.dispose();
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("pagehide", this.onPageHide);
  }
}

const section = document.querySelector("#cricket-experience");
const stage = section?.querySelector(".experience-sticky");
const video = document.querySelector("#cinematic-video");
const canvas = document.querySelector("#glass-scene");
const loader = document.querySelector("#cinematic-loader");
const skipButton = document.querySelector("#skip-intro");
const soundButton = document.querySelector("#intro-sound");
const flash = document.querySelector(".impact-flash");
const title = document.querySelector(".cinematic-title");

if (section && stage && video && canvas && loader && skipButton && soundButton && title) {
  new CinematicIntro({ section, stage, video, canvas, loader, skipButton, soundButton, flash, title });
}
