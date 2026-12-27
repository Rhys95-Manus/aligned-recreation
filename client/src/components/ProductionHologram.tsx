import React, { useEffect, useRef, useState, type ComponentProps } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import Hologram3D from './Hologram3D';
import type { MocapClipConfig } from '@/data/mocapClips';
import { resolveProductionMocap, rawMocapTime } from '@/lib/productionMocap';
import { prepareMocapClip } from '@/lib/mocapPipeline';
import { applyMocapHologramLook, configureMocapHologramScene } from '@/lib/mocapHologramLook';
import { createHologramLoadAttempt } from '@/lib/hologramLoadAttempt';

type LegacyProps = ComponentProps<typeof Hologram3D>;
type Props = LegacyProps & { motionName: string; pathname?: string; category?: string; subcategory?: string };

/** Unmapped motions and failed RAW assets keep the legacy playback path.
 * onLoadError reports only terminal legacy/fallback failure; a fresh React key retries RAW too.
 */
export default function ProductionHologram({ motionName, pathname, category, subcategory, ...legacy }: Props) {
  const clip = resolveProductionMocap(motionName, pathname ?? window.location.pathname, category, subcategory);
  const [failedClip, setFailedClip] = useState<string | null>(null);
  if (!clip) return <Hologram3D {...legacy} />;
  if (failedClip === clip.id) return <>
    <Hologram3D {...legacy} />
    <span role="status" data-mocap-fallback={clip.id} className="absolute bottom-2 left-2 right-2 rounded bg-black/80 px-2 py-1 text-xs text-amber-300">Professional reference motion is using an alternate animation.</span>
  </>;
  return <RawProductionHologram key={clip.id} config={clip} {...legacy} onFailure={() => setFailedClip(clip.id)} />;
}

function disposeObject(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const skeletons = new Set<THREE.Skeleton>();
  root.traverse(node => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    geometries.add(mesh.geometry);
    (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(material => {
      materials.add(material);
      Object.values(material).forEach(value => { if (value?.isTexture) textures.add(value); });
    });
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) skeletons.add((mesh as THREE.SkinnedMesh).skeleton);
  });
  textures.forEach(texture => texture.dispose());
  materials.forEach(material => material.dispose());
  geometries.forEach(geometry => geometry.dispose());
  skeletons.forEach(skeleton => skeleton.dispose());
}

function RawProductionHologram(props: LegacyProps & { config: MocapClipConfig; onFailure: () => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    let frame = 0;
    let renderer: THREE.WebGLRenderer | undefined;
    let mixer: THREE.AnimationMixer | undefined;
    let target: THREE.Object3D | undefined;
    const assets = new Set<THREE.Object3D>();
    const observers: (() => void)[] = [];
    const attempt = createHologramLoadAttempt({
      onComplete: () => {
        setLoaded(true);
        latest.current.onLoadComplete?.();
      },
      onError: error => {
        console.warn(`[ProductionMocap] ${props.config.id} failed; using the unchanged legacy hologram.`, error);
        latest.current.onFailure();
      },
    });
    const fail = (error: unknown) => attempt.fail(error);
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      // Replay video export relies on this exact ID.
      renderer.domElement.id = 'hologram-3d-canvas';
      renderer.domElement.dataset.animationPath = 'raw-mocap';
      renderer.domElement.dataset.mocapClip = props.config.id;
      renderer.domElement.dataset.modelUrl = props.config.targetModel;
      container.appendChild(renderer.domElement);
      const scene = new THREE.Scene();
      configureMocapHologramScene(scene, renderer);
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
      camera.position.set(0, 0.5, 4.5);
      camera.lookAt(0, 0.5, 0);
      const pivot = new THREE.Group();
      scene.add(pivot);
      const resize = () => {
        if (!renderer || cancelled) return;
        const width = Math.max(container.clientWidth, 1), height = Math.max(container.clientHeight, 1);
        renderer.setSize(width, height);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
      };
      const resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(container);
      observers.push(() => resizeObserver.disconnect());
      resize();
      let action: THREE.AnimationAction | undefined;
      let duration = 0;
      let previousTime = -1;
      const render = () => {
        if (cancelled || !renderer) return;
        // External Replay progress is authoritative for both pause and seek.
        // Metrics, reference ranges, and corrected clips NEVER touch this rig.
        if (action && mixer) {
          const time = rawMocapTime(latest.current.playbackProgress ?? 0, duration);
          if (time !== previousTime) {
            action.time = time;
            mixer.update(0);
            previousTime = time;
          }
          renderer.domElement.dataset.clipTime = time.toFixed(6);
          renderer.domElement.dataset.clipDuration = duration.toFixed(6);
        }
        pivot.rotation.y = THREE.MathUtils.degToRad(latest.current.rotationAngle ?? 0);
        renderer.domElement.dataset.rotation = String(latest.current.rotationAngle ?? 0);
        renderer.render(scene, camera);
        frame = requestAnimationFrame(render);
      };
      render();
      const canvas = renderer.domElement;
      let dragX: number | null = null;
      const down = (event: PointerEvent) => { dragX = event.clientX; canvas.setPointerCapture(event.pointerId); };
      const move = (event: PointerEvent) => {
        if (dragX === null) return;
        const angle = (latest.current.rotationAngle ?? 0) + (event.clientX - dragX) * 0.5;
        dragX = event.clientX;
        latest.current.onRotationChange?.(angle);
      };
      const up = () => { dragX = null; };
      canvas.style.touchAction = 'none';
      canvas.addEventListener('pointerdown', down);
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
      canvas.addEventListener('pointercancel', up);
      observers.push(() => {
        canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', up);
      });
      void (async () => {
        const gltf = await new GLTFLoader().loadAsync(props.config.targetModel);
        if (!attempt.isPending()) { disposeObject(gltf.scene); return; }
        assets.add(gltf.scene);
        const fbx = await new FBXLoader().loadAsync(props.config.fbxUrl);
        if (!attempt.isPending()) { disposeObject(fbx); return; }
        assets.add(fbx);
        // Retarget the untouched meter-scale target BEFORE display scaling.
        const box = new THREE.Box3().setFromObject(gltf.scene);
        const prepared = prepareMocapClip(gltf.scene, fbx, props.config);
        assets.add(prepared.sourceRig);
        target = prepared.targetMesh;
        mixer = new THREE.AnimationMixer(target);
        action = mixer.clipAction(prepared.clip);
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();
        duration = prepared.clip.duration;
        action.time = rawMocapTime(latest.current.playbackProgress ?? 0, duration);
        mixer.update(0);
        // Use the identical rest-pose framing and material recipe as production.
        // Keep framing separate from the retargeted root/bone transforms.
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const scale = 3.5 / Math.max(size.x, size.y, size.z);
        const display = new THREE.Group();
        display.scale.setScalar(scale);
        display.position.set(-center.x * scale, -box.min.y * scale - 1.6, -center.z * scale);
        display.add(gltf.scene);
        pivot.add(display);
        applyMocapHologramLook(gltf.scene);
        attempt.complete();
      })().catch(fail);
    } catch (error) { fail(error); }
    return () => {
      attempt.cancel();
      cancelled = true;
      cancelAnimationFrame(frame);
      observers.forEach(disconnect => disconnect());
      mixer?.stopAllAction();
      if (target) mixer?.uncacheRoot(target);
      assets.forEach(disposeObject);
      renderer?.dispose();
      renderer?.domElement.remove();
    };
  }, [props.config]);

  return <div ref={containerRef} className="absolute inset-0" data-production-mocap={props.config.id}>
    {!loaded && <div className="absolute inset-0 flex items-center justify-center text-cyan-400 bg-[#0a0e27]">Loading professional reference motion…</div>}
  </div>;
}
