import { gsap } from "/vendor/gsap/index.js";
import ScrollTrigger from "/vendor/gsap/ScrollTrigger.js";
import { cinematicConfig } from "./cinematic-config.js";
import { DashboardReveal } from "./dashboard-reveal.js";
import { ScrollVideo } from "./scroll-video.js";
import { CinematicAudio } from "./cinematic-audio.js";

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
    this.currentProgress = 0;
    this.glassRequested = false;
    this.currentBeat = -1;
    this.start();
  }

  sizeSection() {
    const width = document.documentElement.clientWidth;
    this.section.style.setProperty("--experience-width", `${width}px`);
    this.section.style.setProperty("--experience-half-width", `${width / 2}px`);
    this.updateControlsPosition(this.currentProgress);
  }

  updateControlsPosition(progress) {
    const scrollDistance = window.innerHeight * this.config.scrollDistanceVh / 100;
    const headerHeight = this.body.querySelector(".topbar")?.getBoundingClientRect().height
      || (window.innerWidth <= 760 ? 62 : 72);
    const top = progress * scrollDistance > headerHeight - 8
      ? 16
      : headerHeight + 12;
    this.stage.style.setProperty("--intro-controls-top", `${top}px`);
  }

  async loadGlass() {
    if (this.glassRequested) return;
    this.glassRequested = true;
    try {
      const { GlassFracture } = await import("./glass-fracture.js");
      this.glass = new GlassFracture(this.canvas, this.video, this.config);
      this.glass.setProgress(this.currentProgress);
      if (this.currentProgress >= 1) this.glass.release();
    } catch (error) {
      this.body.classList.add("three-unavailable");
      console.warn("WebGL glass is unavailable; using the lightweight transition.", error);
    }
  }

  applyProgress(progress) {
    this.currentProgress = progress;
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
    this.title.style.setProperty("--brand-sweep", `${logoEntry * 100}%`);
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
      this.glassObserver = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          this.glassObserver.disconnect();
          this.loadGlass();
        }
      }, { rootMargin: "200px 0px" });
      this.glassObserver.observe(this.section);

      const timeline = gsap.timeline({
        scrollTrigger: {
          trigger: this.section,
          pin: this.section,
          start: "top top",
          end: () => `+=${window.innerHeight * this.config.scrollDistanceVh / 100}`,
          scrub: true,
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
    this.scrollVideo.dispose();
    this.audio.dispose();
    this.soundButton.removeEventListener("click", this.onSoundClick);
    if (this.glass) this.glass.dispose();
    if (this.glassObserver) this.glassObserver.disconnect();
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
