export class DashboardReveal {
  constructor(body, config) {
    this.body = body;
    this.config = config;
  }

  setProgress(progress) {
    this.body.classList.toggle(
      "dashboard-unveiled",
      progress >= this.config.dashboardRevealProgress && progress < 1
    );
  }

  finish() {
    this.body.classList.remove("dashboard-unveiled");
  }
}
