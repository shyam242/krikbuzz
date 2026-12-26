import * as THREE from "/vendor/three/three.module.js";

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const smoothstep = value => value * value * (3 - 2 * value);

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function clipCell(cell, point, other) {
  const normalX = other.x - point.x;
  const normalY = other.y - point.y;
  const midpointX = (point.x + other.x) / 2;
  const midpointY = (point.y + other.y) / 2;
  const result = [];

  for (let index = 0; index < cell.length; index++) {
    const current = cell[index];
    const next = cell[(index + 1) % cell.length];
    const currentSide = (current.x - midpointX) * normalX + (current.y - midpointY) * normalY;
    const nextSide = (next.x - midpointX) * normalX + (next.y - midpointY) * normalY;
    const currentInside = currentSide <= 1e-7;
    const nextInside = nextSide <= 1e-7;

    if (currentInside) result.push(current);
    if (currentInside !== nextInside) {
      const amount = currentSide / (currentSide - nextSide);
      result.push({
        x: current.x + (next.x - current.x) * amount,
        y: current.y + (next.y - current.y) * amount
      });
    }
  }
  return result;
}

function makeSeeds(count, width, height, impact, random) {
  const seeds = [];
  const radius = Math.min(width, height);
  const radialCount = Math.min(20, Math.floor(count * 0.62));

  for (let index = 0; index < radialCount; index++) {
    const ring = index < Math.ceil(radialCount * 0.58) ? 0.19 : 0.4;
    const angle = (index / radialCount) * Math.PI * 2 + (random() - 0.5) * 0.24;
    const distance = radius * ring * (0.72 + random() * 0.55);
    seeds.push({
      x: clamp(impact.x + Math.cos(angle) * distance, -width / 2 + 0.08, width / 2 - 0.08),
      y: clamp(impact.y + Math.sin(angle) * distance, -height / 2 + 0.08, height / 2 - 0.08)
    });
  }

  while (seeds.length < count) {
    seeds.push({
      x: (random() - 0.5) * width * 0.94,
      y: (random() - 0.5) * height * 0.92
    });
  }
  return seeds;
}

function makeFractureLines(impact, width, height, random) {
  const vertices = [];
  const rays = 18;
  for (let ray = 0; ray < rays; ray++) {
    const angle = ray / rays * Math.PI * 2 + (random() - 0.5) * 0.13;
    const direction = new THREE.Vector2(Math.cos(angle), Math.sin(angle));
    const extent = Math.min(
      width / 2 / Math.max(0.001, Math.abs(direction.x)),
      height / 2 / Math.max(0.001, Math.abs(direction.y))
    ) * (0.92 + random() * 0.12);
    const normal = new THREE.Vector2(-direction.y, direction.x);
    const points = [];
    const segments = 5;

    for (let step = 0; step <= segments; step++) {
      const distance = extent * step / segments;
      const jitter = step === 0 || step === segments ? 0 : (random() - 0.5) * Math.min(width, height) * 0.018;
      points.push(new THREE.Vector3(
        impact.x + direction.x * distance + normal.x * jitter,
        impact.y + direction.y * distance + normal.y * jitter,
        2.2
      ));
    }
    for (let index = 0; index < points.length - 1; index++) {
      vertices.push(...points[index].toArray(), ...points[index + 1].toArray());
    }

    if (ray % 2 === 0) {
      const branchAt = 1 + Math.floor(random() * 3);
      const branchSign = random() > 0.5 ? 1 : -1;
      const origin = points[branchAt];
      const branchAngle = angle + branchSign * (0.44 + random() * 0.36);
      const branchLength = extent * (0.14 + random() * 0.16);
      const branchEnd = new THREE.Vector3(
        origin.x + Math.cos(branchAngle) * branchLength,
        origin.y + Math.sin(branchAngle) * branchLength,
        2.2
      );
      vertices.push(...origin.toArray(), ...branchEnd.toArray());
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  return geometry;
}

export class GlassShard {
  constructor(mesh, outline, seed, impact, properties) {
    this.mesh = mesh;
    this.outline = outline;
    this.seed = seed;
    this.impact = impact;
    this.properties = properties;
    this.offset = new THREE.Vector3();
    this.velocity = new THREE.Vector3();
    this.targetOffset = new THREE.Vector3();
    this.basePosition = new THREE.Vector3();
    this.baseRotation = new THREE.Euler();
    this.burstPosition = new THREE.Vector3();
    this.restingPosition = new THREE.Vector3();
  }

  setPose(progress, config, width, height) {
    const { impactStartProgress, impactEndProgress, explosionEndProgress, explosionStrength } = config;
    const explode = smoothstep(clamp(
      (progress - impactEndProgress) / (explosionEndProgress - impactEndProgress), 0, 1
    ));
    const settle = smoothstep(clamp(
      (progress - explosionEndProgress) / (1 - explosionEndProgress), 0, 1
    ));
    const impulse = Math.max(0, progress - impactStartProgress);
    const { direction, distance, depthVelocity, angularVelocity, keep } = this.properties;
    const burstDistance = distance * explode * explosionStrength;
    this.burstPosition.set(
      this.seed.x + direction.x * burstDistance,
      this.seed.y + direction.y * burstDistance,
      this.mesh.userData.initialZ + depthVelocity * explode
    );
    const restDirection = this.properties.restDirection;
    const distanceToHorizontalEdge = restDirection.x > 0
      ? (width / 2 - this.seed.x) / restDirection.x
      : restDirection.x < 0 ? (-width / 2 - this.seed.x) / restDirection.x : Infinity;
    const distanceToVerticalEdge = restDirection.y > 0
      ? (height / 2 - this.seed.y) / restDirection.y
      : restDirection.y < 0 ? (-height / 2 - this.seed.y) / restDirection.y : Infinity;
    const edgeDistance = Math.min(distanceToHorizontalEdge, distanceToVerticalEdge) * 0.94;
    this.restingPosition.set(
      this.seed.x + restDirection.x * edgeDistance,
      this.seed.y + restDirection.y * edgeDistance,
      this.mesh.userData.initialZ + depthVelocity * 0.8
    );

    const edgeSettling = keep ? Math.max(settle, explode * 0.94) : settle;
    this.basePosition.copy(this.burstPosition).lerp(this.restingPosition, edgeSettling);
    const rotationAmount = explode * (0.25 + impulse * 7.5);
    this.baseRotation.set(
      this.properties.initialRotation.x + angularVelocity.x * rotationAmount,
      this.properties.initialRotation.y + angularVelocity.y * rotationAmount,
      this.properties.initialRotation.z + angularVelocity.z * rotationAmount
    );
    const fracture = smoothstep(clamp(
      (progress - impactStartProgress) / (impactEndProgress - impactStartProgress), 0, 1
    ));
    const opacity = progress < impactStartProgress ? 0 : keep
      ? 0.17 * (1 - settle)
      : Math.max(0, 0.14 * (1 - settle * 1.5));
    this.mesh.material.opacity = opacity * fracture;
    const edgeOpacity = keep
      ? 0.88 * (1 - settle)
      : Math.max(0, 0.82 * (1 - settle * 1.8));
    this.outline.material.opacity = edgeOpacity * fracture;
    this.mesh.visible = opacity * fracture > 0.008;
    this.outline.visible = edgeOpacity * fracture > 0.008;
  }
}

export class CursorInteraction {
  constructor(stage, camera, shards, config, pointerPlane, requestRender) {
    this.stage = stage;
    this.camera = camera;
    this.shards = shards;
    this.shardMeshes = shards.map(shard => shard.mesh);
    this.config = config;
    this.pointerPlane = pointerPlane;
    this.requestRender = requestRender;
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2(2, 2);
    this.pointerWorld = new THREE.Vector3();
    this.cameraOffset = new THREE.Vector2();
    this.pointerActive = false;
    this.enabled = false;
    this.onMove = this.onMove.bind(this);
    this.onLeave = this.onLeave.bind(this);
    this.start();
  }

  start() {
    if (this.enabled) return;
    this.enabled = true;
    window.addEventListener("pointermove", this.onMove, { passive: true });
    this.stage.addEventListener("pointerleave", this.onLeave, { passive: true });
  }

  suspend() {
    if (!this.enabled) return;
    this.enabled = false;
    window.removeEventListener("pointermove", this.onMove);
    this.stage.removeEventListener("pointerleave", this.onLeave);
    this.pointerActive = false;
  }

  onMove(event) {
    const rect = this.stage.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
      this.pointerActive = false;
      return;
    }
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    this.pointerActive = event.pointerType !== "touch" || event.buttons > 0;
    this.requestRender();
  }

  onLeave() {
    this.pointerActive = false;
    this.requestRender();
  }

  update(delta, progress, time) {
    this.cameraOffset.set(0, 0);
    const interactive = progress >= this.config.cursorStartProgress && this.pointerActive;
    let hovered = null;
    if (interactive) {
      this.cameraOffset.set(this.pointer.x * 0.085, this.pointer.y * 0.055);
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const planeHit = this.raycaster.intersectObject(this.pointerPlane, false)[0];
      if (planeHit) this.pointerWorld.copy(planeHit.point);
      const intersections = this.raycaster.intersectObjects(
        this.shardMeshes, false
      );
      hovered = new Set(intersections.map(hit => hit.object));
    }

    const spring = this.config.springStiffness * delta;
    const damping = Math.exp(-this.config.springDamping * delta);
    const ambient = progress >= this.config.explosionEndProgress;
    for (const shard of this.shards) {
      let repelX = 0;
      let repelY = 0;
      if (interactive) {
        const depthWeight = clamp((shard.mesh.position.z + 2.5) / 8, 0.08, 0.55);
        const distanceX = shard.mesh.position.x - this.pointerWorld.x;
        const distanceY = shard.mesh.position.y - this.pointerWorld.y;
        const distance = Math.hypot(distanceX, distanceY);
        const radius = this.config.cursorRepulsionRadius;

        if (distance < radius) {
          const proximity = (1 - distance / radius) ** 2;
          const strength = proximity * (hovered.has(shard.mesh) ? 0.82 : 0.58);
          const inverseDistance = 1 / Math.max(0.08, distance);
          repelX = distanceX * inverseDistance * strength;
          repelY = distanceY * inverseDistance * strength;
        }
        shard.targetOffset.set(
          repelX + this.pointer.x * 0.12 * depthWeight,
          repelY + this.pointer.y * 0.09 * depthWeight,
          0
        );
      } else {
        shard.targetOffset.set(0, 0, 0);
      }

      shard.velocity.x += (shard.targetOffset.x - shard.offset.x) * spring;
      shard.velocity.y += (shard.targetOffset.y - shard.offset.y) * spring;
      shard.velocity.multiplyScalar(damping);
      shard.offset.addScaledVector(shard.velocity, delta);
      const floatX = ambient ? Math.sin(time * 0.62 + shard.properties.phase) * 0.018 : 0;
      const floatY = ambient ? Math.cos(time * 0.53 + shard.properties.phase) * 0.018 : 0;
      shard.mesh.position.set(
        shard.basePosition.x + shard.offset.x + floatX,
        shard.basePosition.y + shard.offset.y + floatY,
        shard.basePosition.z + shard.offset.z
      );
      shard.mesh.rotation.set(
        shard.baseRotation.x + (ambient ? shard.properties.ambientRotation.x * time : 0) + repelY * 0.12,
        shard.baseRotation.y + (ambient ? shard.properties.ambientRotation.y * time : 0) - repelX * 0.12,
        shard.baseRotation.z + (ambient ? shard.properties.ambientRotation.z * time : 0)
      );
      shard.outline.position.copy(shard.mesh.position);
      shard.outline.rotation.copy(shard.mesh.rotation);
    }

    this.camera.position.x += (this.cameraOffset.x - this.camera.position.x) * Math.min(1, delta * 4);
    this.camera.position.y += (this.cameraOffset.y - this.camera.position.y) * Math.min(1, delta * 4);
    this.camera.lookAt(0, 0, 0);
    return this.shards.some(shard =>
      shard.offset.lengthSq() > 0.0001 || shard.velocity.lengthSq() > 0.0001
    );
  }

  dispose() {
    this.suspend();
  }
}

export class GlassFracture {
  constructor(canvas, video, config) {
    this.canvas = canvas;
    this.video = video;
    this.config = config;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 80);
    this.camera.position.z = 24;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: window.innerWidth >= 760,
      powerPreference: "high-performance"
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = window.innerWidth < 760
      ? THREE.NoToneMapping
      : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.width = 0;
    this.height = 0;
    this.shards = [];
    this.cracks = null;
    this.progress = 0;
    this.active = true;
    this.released = false;
    this.lastTime = 0;
    this.frame = 0;
    this.random = seededRandom(20261223);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x34302b, 1.25));
    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(-2.5, 4, 9);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xffe6c6, 1.35);
    rim.position.set(3.5, -2, 5);
    this.scene.add(rim);

    this.pointerPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })
    );
    this.pointerPlane.position.z = 0;
    this.scene.add(this.pointerPlane);

    this.resize = this.resize.bind(this);
    this.render = this.render.bind(this);
    this.onVisibilityChange = this.onVisibilityChange.bind(this);
    this.resize();
    this.interaction = new CursorInteraction(
      canvas.parentElement,
      this.camera,
      this.shards,
      config,
      this.pointerPlane,
      () => this.startRendering()
    );
    this.observer = new IntersectionObserver(entries => {
      this.active = entries[0].isIntersecting;
      if (this.active) this.startRendering();
      else this.stopRendering();
    }, { threshold: 0 });
    this.observer.observe(canvas.parentElement);
    window.addEventListener("resize", this.resize, { passive: true });
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    this.startRendering();
  }

  onVisibilityChange() {
    if (document.hidden) this.stopRendering();
    else if (this.active) this.startRendering();
  }

  getImpact(width, height) {
    const bounds = this.canvas.getBoundingClientRect();
    width = Number.isFinite(width) && width > 0 ? width : Math.max(1, bounds.width || window.innerWidth);
    height = Number.isFinite(height) && height > 0 ? height : Math.max(1, bounds.height || window.innerHeight);
    const videoWidth = Number.isFinite(this.video.videoWidth) && this.video.videoWidth > 0
      ? this.video.videoWidth
      : 848;
    const videoHeight = Number.isFinite(this.video.videoHeight) && this.video.videoHeight > 0
      ? this.video.videoHeight
      : 480;
    const fit = getComputedStyle(this.video).objectFit;
    const scale = fit === "contain"
      ? Math.min(width / videoWidth, height / videoHeight)
      : Math.max(width / videoWidth, height / videoHeight);
    const renderedWidth = videoWidth * scale;
    const renderedHeight = videoHeight * scale;
    const screenX = (width - renderedWidth) / 2 + this.config.impactPoint.x * renderedWidth;
    const screenY = (height - renderedHeight) / 2 + this.config.impactPoint.y * renderedHeight;
    return new THREE.Vector2(
      (screenX / width - 0.5) * this.width,
      (0.5 - screenY / height) * this.height
    );
  }

  resize() {
    const bounds = this.canvas.getBoundingClientRect();
    const width = Number.isFinite(bounds.width) && bounds.width > 0
      ? bounds.width
      : Math.max(1, window.innerWidth);
    const height = Number.isFinite(bounds.height) && bounds.height > 0
      ? bounds.height
      : Math.max(1, window.innerHeight);
    this.width = 12 * width / height;
    this.height = 12;
    this.camera.left = -this.width / 2;
    this.camera.right = this.width / 2;
    this.camera.top = this.height / 2;
    this.camera.bottom = -this.height / 2;
    this.camera.updateProjectionMatrix();
    const isMobile = width < 760;
    this.isMobile = isMobile;
    const pixelRatio = Math.min(
      window.devicePixelRatio || 1,
      isMobile ? this.config.mobileMaxPixelRatio : this.config.maxPixelRatio
    );
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.pointerPlane.scale.set(this.width / 200, this.height / 200, 1);
    if (!this.released) this.rebuild();
  }

  rebuild() {
    this.clearShards();
    this.random = seededRandom(20261223);
    const isMobile = this.width < 12 * 760 / Math.max(1, window.innerHeight);
    const count = isMobile ? this.config.mobileFragmentCount : this.config.fragmentCount;
    const canvasBounds = this.canvas.getBoundingClientRect();
    const impact = this.getImpact(
      this.canvas.clientWidth || canvasBounds.width,
      this.canvas.clientHeight || canvasBounds.height
    );
    const seeds = makeSeeds(count, this.width, this.height, impact, this.random);
    const faceBase = this.isMobile
      ? new THREE.MeshLambertMaterial({
        color: 0xf6f5f0,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      })
      : new THREE.MeshPhysicalMaterial({
        color: 0xf6f5f0,
        roughness: 0.16,
        metalness: 0,
        transmission: 0.92,
        thickness: 0.16,
        ior: 1.45,
        clearcoat: 0.72,
        clearcoatRoughness: 0.18,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false
      });
    const edgeBase = new THREE.LineBasicMaterial({
      color: 0xf7f5ef,
      transparent: true,
      opacity: 0,
      depthWrite: false
    });
    const bounds = [
      { x: -this.width / 2, y: -this.height / 2 },
      { x: this.width / 2, y: -this.height / 2 },
      { x: this.width / 2, y: this.height / 2 },
      { x: -this.width / 2, y: this.height / 2 }
    ];

    for (let index = 0; index < seeds.length; index++) {
      let polygon = bounds;
      for (let otherIndex = 0; otherIndex < seeds.length && polygon.length > 2; otherIndex++) {
        if (index !== otherIndex) polygon = clipCell(polygon, seeds[index], seeds[otherIndex]);
      }
      if (polygon.length < 3) continue;
      const center = polygon.reduce((sum, point) => ({
        x: sum.x + point.x / polygon.length,
        y: sum.y + point.y / polygon.length
      }), { x: 0, y: 0 });
      const shape = new THREE.Shape();
      polygon.forEach((point, pointIndex) => {
        const x = point.x - center.x;
        const y = point.y - center.y;
        if (pointIndex === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
      });
      shape.closePath();
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: 0.055,
        bevelEnabled: true,
        bevelSegments: 1,
        bevelSize: 0.018,
        bevelThickness: 0.012,
        curveSegments: 1
      });
      geometry.translate(0, 0, -0.0275);
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry, faceBase.clone());
      const edgeGeometry = new THREE.EdgesGeometry(geometry, 18);
      const outline = new THREE.LineSegments(edgeGeometry, edgeBase.clone());
      const initialZ = -1.5 + this.random() * 3;
      mesh.position.set(center.x, center.y, initialZ);
      outline.position.copy(mesh.position);
      mesh.userData.initialZ = initialZ;
      mesh.visible = false;
      outline.visible = false;
      this.scene.add(mesh, outline);

      const dx = center.x - impact.x;
      const dy = center.y - impact.y;
      const magnitude = Math.hypot(dx, dy) || 1;
      const angleJitter = (this.random() - 0.5) * 0.38;
      const angle = Math.atan2(dy, dx) + angleJitter;
      const direction = new THREE.Vector2(Math.cos(angle), Math.sin(angle));
      const angularVelocity = new THREE.Vector3(
        (this.random() - 0.5) * 2.4,
        (this.random() - 0.5) * 2.4,
        (this.random() - 0.5) * 3.4
      );
      const edgeMargin = Math.min(
        this.width / 2 - Math.abs(center.x),
        this.height / 2 - Math.abs(center.y)
      );
      const centerDistance = Math.hypot(center.x, center.y);
      const restDirection = new THREE.Vector2(center.x, center.y);
      if (restDirection.lengthSq() < 0.04) restDirection.set(dx, dy);
      restDirection.normalize();
      const properties = {
        direction,
        restDirection,
        distance: Math.min(this.width, this.height) * (0.18 + this.random() * 0.38),
        depthVelocity: (this.random() - 0.38) * 6.5,
        angularVelocity,
        initialRotation: new THREE.Euler(
          (this.random() - 0.5) * 0.08,
          (this.random() - 0.5) * 0.08,
          (this.random() - 0.5) * 0.08
        ),
        ambientRotation: new THREE.Vector3(
          (this.random() - 0.5) * 0.018,
          (this.random() - 0.5) * 0.018,
          (this.random() - 0.5) * 0.014
        ),
        phase: this.random() * Math.PI * 2,
        keep: edgeMargin < Math.min(this.width, this.height) * 0.3
          && centerDistance > Math.min(this.width, this.height) * 0.38
          && this.random() > 0.18
      };
      const shard = new GlassShard(mesh, outline, new THREE.Vector2(center.x, center.y), impact, properties);
      shard.basePosition.set(center.x, center.y, initialZ);
      this.shards.push(shard);
    }

    faceBase.dispose();
    edgeBase.dispose();
    if (this.interaction) {
      this.interaction.shards = this.shards;
      this.interaction.shardMeshes = this.shards.map(shard => shard.mesh);
    }
    const cracks = new THREE.LineSegments(
      makeFractureLines(impact, this.width, this.height, this.random),
      new THREE.LineBasicMaterial({ color: 0xfffcf4, transparent: true, opacity: 0, depthWrite: false })
    );
    this.scene.add(cracks);
    this.cracks = cracks;
  }

  clearShards() {
    for (const shard of this.shards) {
      this.scene.remove(shard.mesh, shard.outline);
      shard.mesh.geometry.dispose();
      shard.mesh.material.dispose();
      shard.outline.geometry.dispose();
      shard.outline.material.dispose();
    }
    this.shards = [];
    if (this.cracks) {
      this.scene.remove(this.cracks);
      this.cracks.geometry.dispose();
      this.cracks.material.dispose();
      this.cracks = null;
    }
  }

  setProgress(progress) {
    this.progress = clamp(progress, 0, 1);
    if (this.released && this.progress < 1) this.restore();
    if (this.released || !this.cracks) return;
    const impactProgress = smoothstep(clamp(
      (progress - this.config.impactStartProgress) /
      (this.config.impactEndProgress - this.config.impactStartProgress), 0, 1
    ));
    const crackFade = smoothstep(clamp(
      (progress - this.config.impactEndProgress) /
      (this.config.explosionEndProgress - this.config.impactEndProgress), 0, 1
    ));
    this.cracks.material.opacity = progress < this.config.impactStartProgress
      ? 0
      : 0.62 * impactProgress * (1 - crackFade);
    this.shards.forEach(shard => shard.setPose(progress, this.config, this.width, this.height));
    if (this.active && this.progress >= this.config.glassActivationProgress) this.startRendering();
  }

  startRendering() {
    if (this.frame || this.released || !this.active || document.hidden ||
        this.progress < this.config.glassActivationProgress) return;
    this.frame = requestAnimationFrame(this.render);
  }

  stopRendering() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  render(time) {
    this.frame = 0;
    if (this.released || !this.active || document.hidden) return;
    const delta = Math.min(0.05, Math.max(0, (time - this.lastTime) / 1000));
    this.lastTime = time;
    const hasMotion = this.interaction.update(delta, this.progress, time / 1000);
    this.renderer.render(this.scene, this.camera);
    if ((this.progress >= this.config.explosionEndProgress && this.progress < 1) || hasMotion) {
      this.frame = requestAnimationFrame(this.render);
    }
  }

  release() {
    if (this.released) return;
    this.stopRendering();
    this.clearShards();
    this.interaction.suspend();
    this.released = true;
  }

  restore() {
    if (!this.released) return;
    this.released = false;
    this.interaction.start();
    this.rebuild();
    this.shards.forEach(shard => shard.setPose(this.progress, this.config, this.width, this.height));
    this.startRendering();
  }

  dispose() {
    this.release();
    this.observer.disconnect();
    window.removeEventListener("resize", this.resize);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.interaction.dispose();
    this.pointerPlane.geometry.dispose();
    this.pointerPlane.material.dispose();
    this.renderer.dispose();
  }
}
