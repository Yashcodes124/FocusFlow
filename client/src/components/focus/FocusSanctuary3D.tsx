import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import {
  ChevronDown,
  ChevronUp,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
} from "lucide-react";
import { formatTimerClock } from "../../utils/focusTimer";

interface FocusSanctuary3DProps {
  open: boolean;
  onClose: () => void;
  remainingSeconds: number;
  plannedSeconds: number;
  running: boolean;
  label: string;
  onToggleRun: () => void;
  onReset: () => void;
}

function detectSoftwareWebGL(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
    if (!debugInfo) return false;
    const rendererStr = String(
      gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? "",
    );
    return /SwiftShader|llvmpipe|Software|Basic Render Driver/i.test(
      rendererStr,
    );
  } catch {
    return false;
  }
}

function createWalnutTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 256;
  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = size;
  colorCanvas.height = size;
  const ctx = colorCanvas.getContext("2d")!;

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext("2d")!;

  ctx.fillStyle = "#5c4033";
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = "#808080";
  bCtx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y++) {
    const wave =
      Math.sin(y * 0.14) * 10 +
      Math.sin(y * 0.43) * 4 +
      Math.cos(y * 0.05) * 6;
    const shade = Math.max(0, Math.min(255, 86 + wave));
    ctx.fillStyle = `rgb(${Math.round(shade + 14)}, ${Math.round(shade * 0.72)}, ${Math.round(shade * 0.54)})`;
    ctx.fillRect(0, y, size, 1);

    const bumpVal = Math.max(0, Math.min(255, 128 + wave * 3));
    bCtx.fillStyle = `rgb(${Math.round(bumpVal)}, ${Math.round(bumpVal)}, ${Math.round(bumpVal)})`;
    bCtx.fillRect(0, y, size, 1);
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;

  return { map, bumpMap };
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.08,
    size / 2,
    size / 2,
    size * 0.48,
  );
  grad.addColorStop(0, "rgba(38, 34, 28, 0.36)");
  grad.addColorStop(0.55, "rgba(38, 34, 28, 0.14)");
  grad.addColorStop(1, "rgba(38, 34, 28, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Full-bleed sunlit minimalist 3D Focus Sanctuary featuring a composite
 * sculptural walnut, brushed brass, and blown-glass hourglass timepiece
 * synchronized to the live Pomodoro timer progress.
 */
export function FocusSanctuary3D({
  open,
  onClose,
  remainingSeconds,
  plannedSeconds,
  running,
  label,
  onToggleRun,
  onReset,
}: FocusSanctuary3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  const progressRatio = Math.min(
    1,
    Math.max(
      0,
      plannedSeconds > 0
        ? (plannedSeconds - remainingSeconds) / plannedSeconds
        : 0,
    ),
  );

  const progressRef = useRef(progressRatio);
  const runningRef = useRef(running);
  const requestRenderRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    progressRef.current = progressRatio;
    runningRef.current = running;
    requestRenderRef.current?.();
  }, [progressRatio, running]);

  useEffect(() => {
    if (!open) return;
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const scene = new THREE.Scene();
    const bgColor = new THREE.Color(0xf4f1ea);
    scene.background = bgColor;
    scene.fog = new THREE.Fog(bgColor, 10, 26);

    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 60);
    camera.position.set(4.5, 2.85, 6.8);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    const isSoftwareGl = detectSoftwareWebGL(renderer);
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.04;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    // Subtle studio HDR environment via RoomEnvironment + PMREM
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.72;
    roomEnv.dispose();

    // Lighting: warm key sun + cool-sky/warm-desk hemisphere + subtle fill
    const hemiLight = new THREE.HemisphereLight(0xf6f9ff, 0xdfd4c0, 0.9);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff4e0, 2.1);
    keyLight.position.set(5.5, 8.0, 4.5);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 20;
      keyLight.shadow.camera.left = -4;
      keyLight.shadow.camera.right = 4;
      keyLight.shadow.camera.top = 4;
      keyLight.shadow.camera.bottom = -4;
      keyLight.shadow.bias = -0.0005;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xdbeafe, 0.65);
    rimLight.position.set(-5.0, 4.0, -4.0);
    scene.add(rimLight);

    // Architectural sunlit desk surface + grounded soft radial contact shadow
    const deskGeo = new THREE.PlaneGeometry(32, 32);
    const deskMat = new THREE.MeshStandardMaterial({
      color: 0xece7dc,
      roughness: 0.92,
      metalness: 0.0,
    });
    const desk = new THREE.Mesh(deskGeo, deskMat);
    desk.rotation.x = -Math.PI / 2;
    desk.position.y = 0;
    desk.receiveShadow = !isSoftwareGl;
    scene.add(desk);

    const shadowTex = createContactShadowTexture();
    const shadowPlaneGeo = new THREE.PlaneGeometry(3.4, 3.4);
    const shadowPlaneMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });
    const contactShadow = new THREE.Mesh(shadowPlaneGeo, shadowPlaneMat);
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.y = 0.003;
    scene.add(contactShadow);

    // Composite Hero Subject: Sculptural Walnut & Brass Focus Hourglass (10 parts in THREE.Group)
    const timepieceGroup = new THREE.Group();
    scene.add(timepieceGroup);

    const { map: walnutMap, bumpMap: walnutBump } = createWalnutTextures();
    const walnutMat = new THREE.MeshStandardMaterial({
      map: walnutMap,
      bumpMap: walnutBump,
      bumpScale: 0.015,
      roughness: 0.56,
      metalness: 0.05,
    });

    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xc9a35b,
      roughness: 0.28,
      metalness: 0.88,
    });

    const slateRingMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.45,
      metalness: 0.35,
    });

    const sandMat = new THREE.MeshStandardMaterial({
      color: 0xd9a760,
      roughness: 0.86,
      metalness: 0.02,
    });

    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xf8fbff,
      roughness: 0.08,
      metalness: 0.02,
      transparent: true,
      opacity: 0.34,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      ior: 1.48,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    // Part 1: Lower beveled walnut plinth
    const basePlinthGeo = new THREE.CylinderGeometry(1.12, 1.24, 0.22, 48);
    const basePlinth = new THREE.Mesh(basePlinthGeo, walnutMat);
    basePlinth.position.y = 0.11;
    basePlinth.castShadow = !isSoftwareGl;
    basePlinth.receiveShadow = !isSoftwareGl;
    timepieceGroup.add(basePlinth);

    // Part 2: Brass bezel ring on base
    const baseBezelGeo = new THREE.TorusGeometry(1.06, 0.032, 16, 48);
    const baseBezel = new THREE.Mesh(baseBezelGeo, brassMat);
    baseBezel.rotation.x = Math.PI / 2;
    baseBezel.position.y = 0.22;
    timepieceGroup.add(baseBezel);

    // Part 3: Recessed slate dial ring
    const dialPlateGeo = new THREE.CylinderGeometry(0.95, 0.95, 0.03, 40);
    const dialPlate = new THREE.Mesh(dialPlateGeo, slateRingMat);
    dialPlate.position.y = 0.225;
    timepieceGroup.add(dialPlate);

    // Part 4: Upper walnut crown cap
    const topCapGeo = new THREE.CylinderGeometry(1.18, 1.1, 0.18, 48);
    const topCap = new THREE.Mesh(topCapGeo, walnutMat);
    topCap.position.y = 3.09;
    topCap.castShadow = !isSoftwareGl;
    timepieceGroup.add(topCap);

    // Part 5: Brass crown bezel
    const topBezelGeo = new THREE.TorusGeometry(1.06, 0.03, 16, 48);
    const topBezel = new THREE.Mesh(topBezelGeo, brassMat);
    topBezel.rotation.x = Math.PI / 2;
    topBezel.position.y = 3.0;
    timepieceGroup.add(topBezel);

    // Parts 6-8: Three brushed brass support pillars + finials
    const pillarGeo = new THREE.CylinderGeometry(0.038, 0.038, 2.78, 16);
    const finialGeo = new THREE.SphereGeometry(0.068, 16, 12);
    const pillarRadius = 0.96;
    for (let i = 0; i < 3; i++) {
      const angle = (i * Math.PI * 2) / 3 + Math.PI / 6;
      const px = Math.cos(angle) * pillarRadius;
      const pz = Math.sin(angle) * pillarRadius;

      const pillar = new THREE.Mesh(pillarGeo, brassMat);
      pillar.position.set(px, 1.61, pz);
      pillar.castShadow = !isSoftwareGl;
      timepieceGroup.add(pillar);

      const topFinial = new THREE.Mesh(finialGeo, brassMat);
      topFinial.position.set(px, 3.22, pz);
      timepieceGroup.add(topFinial);
    }

    // Part 9: Blown-glass hourglass silhouette via LatheGeometry
    const bulbPoints: THREE.Vector2[] = [];
    const bulbSteps = 32;
    for (let i = 0; i <= bulbSteps; i++) {
      const t = i / bulbSteps; // 0 = bottom (y=0.25), 1 = top (y=2.99)
      const y = 0.25 + t * 2.74;
      const centered = (t - 0.5) * 2; // -1 to 1
      const pinch = Math.pow(Math.abs(centered), 0.72);
      const bulge = Math.sin(Math.abs(centered) * Math.PI) * 0.28;
      const r = 0.085 + pinch * 0.58 + bulge * 0.42;
      bulbPoints.push(new THREE.Vector2(r, y));
    }
    const glassGeo = new THREE.LatheGeometry(bulbPoints, 48);
    const glassVessel = new THREE.Mesh(glassGeo, glassMat);
    timepieceGroup.add(glassVessel);

    // Part 10: Dynamic Sand Volumes (top funnel, bottom mound, falling thread)
    const topSandGeo = new THREE.ConeGeometry(0.62, 1.05, 36);
    const topSand = new THREE.Mesh(topSandGeo, sandMat);
    topSand.rotation.x = Math.PI; // Inverted cone tapering to waist
    topSand.position.y = 2.16;
    timepieceGroup.add(topSand);

    const bottomSandGeo = new THREE.ConeGeometry(0.66, 0.96, 36);
    const bottomSand = new THREE.Mesh(bottomSandGeo, sandMat);
    bottomSand.position.y = 0.74;
    timepieceGroup.add(bottomSand);

    const streamGeo = new THREE.CylinderGeometry(0.014, 0.014, 1.24, 10);
    const sandStream = new THREE.Mesh(streamGeo, sandMat);
    sandStream.position.y = 1.0;
    timepieceGroup.add(sandStream);

    // Subtle brass center collar around waist
    const waistRingGeo = new THREE.TorusGeometry(0.14, 0.018, 12, 32);
    const waistRing = new THREE.Mesh(waistRingGeo, brassMat);
    waistRing.rotation.x = Math.PI / 2;
    waistRing.position.y = 1.62;
    timepieceGroup.add(waistRing);

    // OrbitControls with smooth damping and floor constraint
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1.38, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.minDistance = 4.2;
    controls.maxDistance = 12.0;
    controls.minPolarAngle = Math.PI * 0.14;
    controls.maxPolarAngle = Math.PI * 0.485;
    controls.enablePan = false;
    controls.update();

    const updateSandGeometryFromProgress = () => {
      const p = progressRef.current;
      const remaining = Math.max(0.03, 1 - p);
      const accumulated = Math.max(0.04, p);

      topSand.scale.set(
        Math.pow(remaining, 0.42),
        remaining,
        Math.pow(remaining, 0.42),
      );
      topSand.position.y = 1.66 + remaining * 0.52;
      topSand.visible = p < 0.995;

      bottomSand.scale.set(
        0.35 + Math.pow(accumulated, 0.45) * 0.65,
        accumulated,
        0.35 + Math.pow(accumulated, 0.45) * 0.65,
      );
      bottomSand.position.y = 0.25 + (accumulated * 0.96) / 2;

      sandStream.visible = runningRef.current && p < 0.995;
    };

    let disposed = false;
    let rafId = 0;
    let needsRender = true;
    let startTime = performance.now();

    const drawFrame = (now: number) => {
      rafId = 0;
      if (disposed) return;

      const elapsedSec = (now - startTime) / 1000;
      if (!isSoftwareGl && runningRef.current) {
        // Gentle meditative slow rotation only on hardware WebGL while running
        timepieceGroup.rotation.y = Math.sin(elapsedSec * 0.22) * 0.14;
      }

      updateSandGeometryFromProgress();
      controls.update();
      renderer.render(scene, camera);

      if (!isSoftwareGl && runningRef.current) {
        rafId = requestAnimationFrame(drawFrame);
      } else if (needsRender) {
        needsRender = false;
      }
    };

    const scheduleRender = () => {
      if (disposed) return;
      needsRender = true;
      if (!rafId) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    requestRenderRef.current = scheduleRender;
    controls.addEventListener("change", scheduleRender);

    const onResize = () => {
      if (disposed || !container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      scheduleRender();
    };
    window.addEventListener("resize", onResize);

    // Initial render
    startTime = performance.now();
    scheduleRender();

    return () => {
      disposed = true;
      requestRenderRef.current = null;
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onResize);
      controls.removeEventListener("change", scheduleRender);
      controls.dispose();

      // Dispose all GPU resources cleanly
      const geometries = [
        deskGeo,
        shadowPlaneGeo,
        basePlinthGeo,
        baseBezelGeo,
        dialPlateGeo,
        topCapGeo,
        topBezelGeo,
        pillarGeo,
        finialGeo,
        glassGeo,
        topSandGeo,
        bottomSandGeo,
        streamGeo,
        waistRingGeo,
      ];
      geometries.forEach((g) => g.dispose());

      const materials = [
        deskMat,
        shadowPlaneMat,
        walnutMat,
        brassMat,
        slateRingMat,
        sandMat,
        glassMat,
      ];
      materials.forEach((m) => m.dispose());

      walnutMap.dispose();
      walnutBump.dispose();
      shadowTex.dispose();
      envTarget.dispose();
      pmrem.dispose();
      renderer.dispose();

      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="3D Ambient Focus Sanctuary"
      data-testid="focus-sanctuary-3d"
      className="fixed inset-0 z-50 h-screen w-screen overflow-hidden bg-[#f4f1ea]"
    >
      {/* Full-bleed WebGL Canvas */}
      <div ref={mountRef} className="h-full w-full" />

      {/* Minimal top-right exit button (no backdrop-filter over WebGL) */}
      <div className="pointer-events-none fixed inset-x-0 top-0 flex items-center justify-between px-5 py-4">
        <div className="pointer-events-auto rounded-lg border border-slate-200 bg-white px-3.5 py-2 shadow-xs">
          <p className="text-xs font-semibold tracking-tight text-slate-900">
            Focus Sanctuary
          </p>
          <p className="max-w-[220px] truncate text-[11px] text-slate-500">
            {label}
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="pointer-events-auto inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 shadow-xs transition-colors hover:bg-slate-50 hover:text-slate-900"
        >
          <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
          Exit 3D view
        </button>
      </div>

      {/* Compact Collapsible Bottom Control Dock (<= 12% viewport, zero backdrop-filter) */}
      <div className="pointer-events-none fixed inset-x-0 bottom-5 flex justify-center px-4">
        <div className="pointer-events-auto rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-sm">
          {dockCollapsed ? (
            <div className="flex items-center gap-3">
              <span className="font-mono text-base font-semibold tabular-nums text-slate-900">
                {formatTimerClock(remainingSeconds)}
              </span>
              <button
                type="button"
                onClick={() => setDockCollapsed(false)}
                aria-label="Expand timer controls"
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              >
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3 sm:gap-4">
              <span className="font-mono text-2xl font-semibold tracking-tight tabular-nums text-slate-900">
                {formatTimerClock(remainingSeconds)}
              </span>

              <div className="h-5 w-px bg-slate-200" aria-hidden="true" />

              <button
                type="button"
                onClick={onToggleRun}
                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white transition-colors hover:bg-slate-800"
              >
                {running ? (
                  <>
                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                    Pause
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    {progressRatio > 0 ? "Resume" : "Start"}
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={onReset}
                aria-label="Reset timer"
                className="inline-flex min-h-[36px] cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Reset
              </button>

              <button
                type="button"
                onClick={() => setDockCollapsed(true)}
                aria-label="Collapse timer controls"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
