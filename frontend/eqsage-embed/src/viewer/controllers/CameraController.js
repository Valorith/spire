import BABYLON from '@bjs';

import { GameControllerChild } from './GameControllerChild';
import { eqtoBabylonVector } from '../util/vector';
import { focusNameplate, nameplateZoom } from '../helpers/spawnNameplate';
import { spawnRingScale } from '../helpers/spawnPlacement';
import { hasScenePopup, isEditingText } from '../common/shortcuts';
import {
  CAMERA_SPEED_BOOST_MULTIPLIER,
  clampFlySpeed,
} from '../common/cameraSettings';

const { ArcRotateCamera, UniversalCamera, Tools, Vector3 } = BABYLON;
const CLICK_SLOP = 4;
const BUTTON_MASKS = [1, 4, 2];

// Search outwards from the requested heading in five-degree increments.
// A narrow passage can fit between the usual 15-degree samples.
const closePlacementAngles = Array.from({ length: 72 }, (_, i) => Math.ceil(i / 2) * (i % 2 ? 5 : -5));

class CameraController extends GameControllerChild {
  /**
   * @type {import('@babylonjs/core/Cameras').UniversalCamera}
   */
  camera = null;
  isLocked = false;
  speedModified = false;
  unmodifiedSpeed = null;
  movementKeys = new Set();
  keyboardMoveObserver = null;
  keyboardMoveScene = null;
  drag = null;
  play = null;

  get mouseLookActive() {
    return !!this.drag && this.drag.button !== 1;
  }

  canvasInputActive = false;
  previousView = null;
  selectionView = null;
  pendingWheel = null;
  wheelPickCache = null;
  safePointClip = null;
  _localForward = new Vector3(0, 0, 1);
  _worldUp = new Vector3(0, 1, 0);
  _tmpForward = new Vector3();
  _tmpRight = new Vector3();
  _tmpMove = new Vector3();
  _tmpPan = new Vector3();
  _tmpPanOffset = new Vector3();
  _tmpWheelRay = new Vector3();
  _listenersAttached = false;

  get panelBelowCanvas() {
    // Use the same breakpoint as the layout, even just before React mounts the panel.
    return this.canvas && getComputedStyle(this.canvas).getPropertyValue('--spire-panel-below').trim() === '1';
  }

  get editorPanelOpen() {
    return this.canvas?.classList.contains('spire-zone-panel-open') || this.canvas?.classList.contains('sage-tool-open') ||
      this.canvas?.classList.contains('sage-library-open');
  }

  // An inspector can frame a remote record, but only Edit owns free flight.
  get freeCamera() {
    return !this.play;
  }

  rememberView() {
    this.restoreNearPlane();
    this.releaseInput();
    this.clearSelectionView();
    this.previousView = {
      position: this.camera.position.clone(),
      rotation: this.camera.rotation.clone(),
    };
  }

  captureReloadView() {
    const overview = this.ZoneController.overviewPose;
    const capture = (view) => view && ({
      position: view.position.clone(),
      rotation: view.rotation.clone(),
      overview: overview && view.position.equalsWithEpsilon(overview.position) &&
        view.rotation.equalsWithEpsilon(overview.rotation),
    });
    return {
      current: capture(this.camera),
      previous: capture(this.previousView),
      clipForeground: !!this.safePointClip,
    };
  }

  restoreReloadView({ current, previous, clipForeground }, { exact = false } = {}) {
    // Newly visible scenery may change the overview bounds. Keep manual
    // views exact, but use the new overview for either history entry.
    const overview = exact ? null : this.ZoneController.overviewPose;
    if (!current.overview || !overview) {
      this.camera.position.copyFrom(current.position);
      this.camera.rotation.copyFrom(current.rotation);
    }
    this.previousView = previous?.overview && overview ? overview : previous;
    if (clipForeground) {
      this.safePointClip = { ...current, minZ: this.camera.minZ };
      this.camera.minZ = Math.max(this.camera.minZ, 2);
    }
  }

  // Capture before a tool resizes the canvas. Restoring a temporary camera
  // must keep Back, overview detection, and the focused nameplate intact.
  captureToolView() {
    const view = this.captureReloadView();
    const focus = this.selectionView;
    const zoom = focus?.selection.label?.scaling.y;
    const { camera, play } = this;
    const pose = this.ZoneController.overviewPose;
    return (closeUp) => {
      if (this.camera !== camera || this.play !== play || camera.isDisposed() || (play && !play.paused)) {
        return;
      }
      // A user who navigated elsewhere while editing should stay there.
      if (!closeUp && (!focus || this.selectionView?.selection !== focus.selection ||
          !camera.position.equalsWithEpsilon(this.selectionView.position) ||
          !camera.rotation.equalsWithEpsilon(this.selectionView.rotation))) {
        return;
      }
      this.clearSelectionView();
      this.restoreNearPlane();
      this.restoreReloadView(view, { exact: true });
      if (view.current.overview) {
        this.ZoneController.overviewPose = pose;
      }
      if (focus && !focus.selection.label?.isDisposed() && !focus.selection.subject?.isDisposed()) {
        this.selectionView = focus;
        focusNameplate(focus.selection.label, zoom);
      }
    };
  }

  goTo(position, target) {
    if (!this.camera || ![position.x, position.y, position.z].every(Number.isFinite)) {
      return;
    }
    this.rememberView();
    this.aimAt(position, target);
  }

  aimAt(position, target, panelWidth = 0) {
    this.wheelPickCache = null;
    this.camera.position.copyFrom(position);
    if (target) {
      this.camera.setTarget(target);
      // Center the selection between the left tool strip and the open editor.
      if (panelWidth && !this.panelBelowCanvas && this.canvas?.clientHeight) {
        const offset = (panelWidth - 84) / this.canvas.clientHeight;
        this.camera.rotation.y += Math.atan(offset * Math.tan(this.camera.fov / 2));
      }
    }
  }

  focusPlacement(position, { mesh, span = 0, panelWidth = 350, minDistance = 8 } = {}) {
    if (!this.camera || !position) return;
    // A door's coordinates often describe its hinge. Use the world bounds
    // after rotation and scale, with the editable marker as a fallback.
    let target = new Vector3(position.x, position.y + 1, position.z);
    let height = 2;
    if (mesh && !mesh.isDisposed()) {
      const { min, max } = mesh.getHierarchyBoundingVectors(true, child => !child.metadata?.zoneOverlay);
      const size = max.subtract(min);
      if ([size.x, size.y, size.z].every((n) => Number.isFinite(n) && n >= 0)) {
        target = Vector3.Center(min, max);
        height = size.y;
        span = Math.max(size.x, size.y, size.z);
      }
    }
    if (this.play?.placing && !this.play.paused) {
      // Aim from the player's eyes. The chase camera follows this rotation.
      this.play.lookAt(target);
      return;
    }
    this.frameSelection({
      target, heading: Math.PI / 4, height, panelWidth, subject: mesh, minDistance,
      placementSpan: Number.isFinite(span) ? span : 0,
    });
  }

  frameSelection(selection) {
    this.rememberView();
    this.fitSelection(selection);
  }

  clearSelectionView() {
    if (this.selectionView?.selection.label) {
      focusNameplate(this.selectionView.selection.label);
      this.gc.SpawnController?.markRenderLayoutDirty?.();
    }
    this.selectionView = null;
  }

  clearSpawnFocus(nextLabel) {
    const label = this.selectionView?.selection.label;
    if (label && label !== nextLabel) this.clearSelectionView();
  }

  refitSelection(selection = this.selectionView?.selection) {
    if (!this.selectionView) return;
    const { position, rotation } = this.selectionView;
    // Keep the last explicit jump in Previous view. Resizing or replacing
    // a model must never undo a manual turn or move.
    if (!selection || !this.camera?.position.equalsWithEpsilon(position) ||
        !this.camera.rotation.equalsWithEpsilon(rotation) || selection.subject?.isDisposed() || selection.label?.isDisposed() ||
        (selection.panelWidth && !this.editorPanelOpen)) {
      this.clearSelectionView();
      return;
    }
    this.fitSelection(selection);
  }

  fitSelection(selection) {
    const { target, height, panelWidth, subject, placementSpan, label, labelY, span = 0 } = selection;
    let { distance } = selection;
    let rise = Math.max(1.6, height * 0.35);
    const below = this.panelBelowCanvas;
    const width = this.canvas.clientWidth - (below ? 0 : panelWidth + 84);
    const aspect = width > 0 ? Math.min(1, width / this.canvas.clientHeight) : 1;
    const tangent = Math.tan(this.camera.fov / 2);
    let minReach;
    if (placementSpan !== undefined) {
      distance = Math.max(selection.minDistance, placementSpan * 0.78 / (aspect * tangent));
      rise = Math.max(selection.minDistance / 2, Math.min(distance * 0.45, height * 0.5));
      // Keep at least half the span on each side of the center. For a
      // region larger than the room, prioritize the marker itself.
      minReach = subject ? 0.5 / 0.78 : Math.min(0.72, 6 / distance);
    } else {
      distance = Math.max(distance, span * 0.78 / (aspect * tangent));
      // A low, wide animal can fit in a corridor at a much closer range
      // than the diagonal of its bounding box suggests.
      minReach = Math.min(0.72, Math.max(6, height * 1.42, span * 0.63) / distance);
    }
    const labelZoom = (range) => nameplateZoom(label, 2 * range * tangent / this.canvas.clientHeight, width);
    const position = this.findSelectionView(selection, { distance, rise, minReach, labelZoom });
    if (!position) return;
    this.aimAt(position, target, panelWidth);
    const zoom = labelZoom(Vector3.Distance(position, target));
    focusNameplate(label, zoom);
    this.gc.SpawnController?.markRenderLayoutDirty?.();
    const header = below ? 0 : parseFloat(getComputedStyle(this.canvas).getPropertyValue('--spire-header-height')) || 0;
    const topLimit = Math.atan(tangent * (1 - 2 * (header + 5) / this.canvas.clientHeight));
    if (label) {
      // On short screens the enlarged name can cross the canvas edge or
      // end up behind the toolbar. Reserve just enough room above it.
      const top = labelY + (zoom - 0.5) * label.metadata.planeHeight * Math.abs(label.parent.scaling.y);
      const range = Math.hypot(position.x - target.x, position.z - target.z);
      const elevation = Math.atan2(top - position.y, range);
      this.camera.rotation.x = Math.min(this.camera.rotation.x, topLimit - elevation);
    } else if (header && placementSpan && subject?.getTotalVertices?.()) {
      // A level view down a corridor can put the upper corners behind the
      // header. Tilt up only as far as the space below the model allows.
      this.camera.getViewMatrix(true);
      const projection = this.camera.getTransformationMatrix();
      const angles = subject.getBoundingInfo().boundingBox.vectorsWorld.map(point =>
        Math.atan(Vector3.TransformCoordinates(point, projection).y * tangent)
      );
      const overflow = Math.max(...angles) - topLimit;
      const room = Math.min(...angles) + this.camera.fov / 2;
      this.camera.rotation.x -= Math.max(0, Math.min(overflow, room));
    }
    const ring = this.gc.SpawnController?.targetRing;
    if (selection.spawnId != null && ring?.metadata?.spawnId === selection.spawnId &&
        this.canvas.clientWidth && this.canvas.clientHeight) {
      const { clientWidth: w, clientHeight: h } = this.canvas;
      const sidePanel = panelWidth && !below;
      // A resize refits before Babylon renders with the new aspect ratio.
      this.camera.getViewMatrix(true);
      this.camera.getProjectionMatrix();
      const scale = spawnRingScale(ring.getVerticesData('position'), ring.position, this.camera.getTransformationMatrix(), {
        left: -1 + 2 * ((sidePanel ? 84 : 0) + 8) / w,
        right: 1 - 2 * ((sidePanel ? panelWidth : 0) + 8) / w,
        top: 1 - 2 * (header + 8) / h,
        bottom: -1 + 16 / h,
      });
      ring.scaling.setAll(scale);
      ring.computeWorldMatrix(true);
    }
    this.selectionView = {
      selection, position: this.camera.position.clone(), rotation: this.camera.rotation.clone(),
    };
  }

  findSelectionView(selection, { distance, rise, minReach, labelZoom }) {
    const { target, height, subject, placementSpan, label, labelY, span = 0 } = selection;
    let { heading } = selection;
    const labelHalfWidth = label ? label.metadata.textWidth * Math.abs(label.parent.scaling.y) / 2 : 0;
    // Start at the requested heading, then try nearby angles before
    // resorting to the opposite side of the selection in tight rooms.
    const surfaces = this.ZoneController.getSurfaceMeshes(subject);
    const ray = this.camera.getForwardRay();
    // A database point can sit below or beyond this client's terrain.
    // Keep its exact position and frame it against the nearest scenery.
    if (!subject && placementSpan === 0 && this.ZoneController.terrainMeshes.size) {
      ray.origin.copyFrom(target);
      ray.direction.set(0, -1, 0);
      ray.length = this.camera.maxZ;
      if (!this.ZoneController.surfaceIntersections(ray, surfaces).length) {
        ray.direction.y = 1;
        if (this.ZoneController.surfaceIntersections(ray, surfaces).length) {
          rise = -rise;
        } else {
          const center = BABYLON.Mesh.Center([...this.ZoneController.terrainMeshes]);
          heading = Math.atan2(target.x - center.x, target.z - center.z);
          rise = 0;
        }
      }
    }
    const clearance = (eye, dy, offset) => {
      ray.origin.copyFrom(target);
      ray.origin.y += dy;
      if (offset) ray.origin.addInPlace(offset);
      eye.subtractToRef(ray.origin, ray.direction);
      ray.length = ray.direction.length();
      ray.direction.normalize();
      const [hit] = this.ZoneController.surfaceIntersections(ray, surfaces);
      return hit?.hit ? Math.max(0, (hit.distance - 0.3) / ray.length) : 1;
    };
    // Ignore co-located alternatives in a spawn group. Other actors can
    // stand between the camera and a small target even in open terrain.
    const nearby = selection.nearby ?? Object.values(this.gc.SpawnController.spawns).filter(({ rootNode }) => {
      if (!rootNode?.isEnabled()) return false;
      const range = Math.hypot(rootNode.position.x - target.x, rootNode.position.z - target.z);
      return range > 0.5 && range < distance + 1;
    });
    const boundsByActor = new Map();
    const crowded = (eye) => nearby.some((actor) => {
      const { x, z } = actor.rootNode.position;
      const dx = eye.x - target.x;
      const dz = eye.z - target.z;
      const t = ((x - target.x) * dx + (z - target.z) * dz) / (dx * dx + dz * dz);
      if (t <= 0 || t > 1.1) return false;
      if (!boundsByActor.has(actor)) boundsByActor.set(actor, actor.getVisualBounds());
      const bounds = boundsByActor.get(actor);
      if (!bounds) return false;
      const y = target.y + t * (eye.y - target.y);
      const margin = Math.max(bounds.width, bounds.depth) / 2 + 0.5;
      return bounds.minimum.y <= y && bounds.maximum.y >= y &&
        Math.hypot(x - target.x - t * dx, z - target.z - t * dz) < margin;
    });
    // A ray to a prop's pivot can pass through a narrow doorway while
    // the wall still hides most of the model. Test its visible surface.
    const hiddenByWall = (eye, side) => {
      if (!placementSpan || !subject?.getTotalVertices?.()) return false;
      ray.origin.copyFrom(eye);
      return [-0.25, 0.25].some((fraction) => {
        target.add(side.scale(placementSpan * fraction)).subtractToRef(eye, ray.direction);
        ray.length = ray.direction.length() + placementSpan;
        ray.direction.normalize();
        const face = ray.intersectsMesh(subject);
        if (!face.hit) return false;
        ray.length = face.distance;
        const [wall] = this.ZoneController.surfaceIntersections(ray, surfaces);
        return wall?.hit && wall.distance + 0.03 < face.distance;
      });
    };
    let best = -1;
    let position;
    const angles = [0, 45, -45, 90, -90, 135, -135, 180, 30, -30, 60, -60, 120, -120, 150, -150];
    if (subject) angles.splice(1, 0, 15, -15);
    if (placementSpan && subject?.getTotalVertices?.()) {
      const view = this.findPlacementView(selection, { distance, rise, angles, surfaces, crowded });
      if (view) return view;
    }
    for (const step of angles) {
      const yaw = heading + step * Math.PI / 180;
      const eye = target.add(new Vector3(
        Math.sin(yaw) * distance, rise, Math.cos(yaw) * distance
      ));
      const center = clearance(eye, 0);
      if (center <= best) continue;
      const upper = clearance(eye, height * 0.3);
      const lower = clearance(eye, -height * 0.3);
      // A bone arch may pass through the actor itself. If no angle fits
      // all three rays, prefer a clear view of the body over a camera
      // jammed against the same obstacle at its minimum distance.
      const partial = span > 0 && center === 1 && Math.min(upper, lower) < minReach &&
        Math.max(upper, lower) === 1;
      const depth = partial ? center : Math.min(center, upper, lower);
      if (depth <= best) continue;
      // A wall beside the near plane can cover half the screen even when
      // the center ray is clear. Prefer a slightly closer, unobstructed view.
      const side = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
      const room = Math.min(
        depth,
        clearance(eye.add(side), 0, subject ? null : side),
        clearance(eye.subtract(side), 0, subject ? null : side.negate())
      );
      const reach = Math.max(room, depth * 0.8);
      if (reach <= best) continue;
      const candidate = Vector3.Lerp(target, eye, Math.max(minReach, reach));
      const obstructed = crowded(candidate);
      const hidden = hiddenByWall(candidate, side);
      // A name can extend into a wall even when the actor is fully visible.
      // Check the printed text, excluding the transparent texture padding.
      const edge = labelHalfWidth && side.scale(labelHalfWidth * labelZoom(Vector3.Distance(candidate, target)));
      const clipped = edge && (clearance(candidate, labelY - target.y, edge) < 1 ||
        clearance(candidate, labelY - target.y, edge.negate()) < 1);
      const score = reach * (obstructed ? 0.7 : 1) * (clipped ? 0.76 : 1) * (hidden || partial ? 0.5 : 1);
      if (score > best) {
        best = score;
        position = candidate;
        // Preserve the three-quarter view of a prop if it fits. Looking
        // along a room's longest wall can leave a door nearly edge-on.
        if (best === 1 || (subject && !step && !obstructed && !hidden && room >= minReach)) break;
      }
    }
    return position;
  }

  // Many EQ "doors" are scenery. Their pivots can be buried in a wall,
  // terrain or water. Look for a full-size view of the actual surface
  // before moving closer to fit inside a room.
  findPlacementView(selection, { distance, rise, angles, surfaces, crowded }) {
    const { subject, target, placementSpan: size, heading, height } = selection;
    // Rotating a round prop can enlarge its axis-aligned box without
    // changing its silhouette. Limit the side samples and close approach
    // to the longest scaled edge. Use the horizontal span for tall levers.
    const { extendSize, extendSizeWorld } = subject.getBoundingInfo().boundingBox;
    const scaled = extendSize.multiply(subject.absoluteScaling);
    const edge = 2 * Math.max(Math.abs(scaled.x), Math.abs(scaled.y), Math.abs(scaled.z));
    const width = Math.min(edge, 2 * Math.max(extendSizeWorld.x, extendSizeWorld.z));
    const obstacles = surfaces.concat(
      [...this.ZoneController.effectMeshes].filter(mesh => mesh.isVisible && mesh.isEnabled())
    );
    const ray = this.camera.getForwardRay();
    const sample = (eye, side, dx, dy) => {
      ray.origin.copyFrom(eye);
      target.add(side.scale(width * dx)).subtractToRef(eye, ray.direction);
      ray.direction.y += height * dy;
      const range = ray.direction.length();
      ray.length = range + size;
      ray.direction.normalize();
      const face = ray.intersectsMesh(subject);
      ray.length = face.hit ? face.distance : range;
      const [wall] = this.ZoneController.surfaceIntersections(ray, obstacles);
      if (wall?.hit && wall.distance + 0.03 < ray.length) return 0;
      // Allow openings in the model, but prefer a view of its broad side.
      return face.hit ? 1 : 0.75;
    };

    let best = 0;
    let position;
    // Try the full range first, including a high view over rocks and a
    // level view underwater. In a tight corridor, spending the extra
    // framing margin can put both sides of the object past a corner.
    const elevation = Math.max(rise, size * 0.48);
    const views = [[distance, elevation], [distance, size * 1.55], [distance, 0]];
    if (distance > selection.minDistance) {
      // Low, wide props can fit closer than a tall rock or a door. At
      // 68% of the normal range each side has 0.53 of the scaled width.
      const tightSpan = width * 0.68;
      const low = height < tightSpan;
      const range = distance * (low ? tightSpan / size : 0.8);
      const lift = low ? Math.max(rise, width * 0.48) : elevation;
      views.push([Math.max(selection.minDistance, range), lift, low ? closePlacementAngles : angles]);
    }
    for (const [range, lift, steps = angles] of views) {
      for (const step of steps) {
        const yaw = heading + step * Math.PI / 180;
        const eye = target.add(new Vector3(
          Math.sin(yaw) * range, lift, Math.cos(yaw) * range
        ));
        const side = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
        const center = sample(eye, side, 0, 0);
        // The center carries half the score. Skip the remaining raycasts
        // when even a perfect result cannot improve on the current view.
        if (!center || (center + 1) / 2 <= best) continue;
        const partial = 4 * center + sample(eye, side, -0.22, 0) + sample(eye, side, 0.22, 0);
        if ((partial + 2) / 8 <= best) continue;
        const score = (partial + sample(eye, side, 0, 0.25) + sample(eye, side, 0, -0.25)) /
          8 * (crowded(eye) ? 0.7 : 1);
        if (score === 1) return eye;
        if (score > best) {
          position = eye;
          best = score;
        }
      }
      if (best >= 0.94) return position;
    }
    return best >= 0.6 ? position : null;
  }

  goToSafePoint(position) {
    if (!this.camera) return;
    // The overview camera points down. At a dungeon entrance that same
    // heading can fill the screen with a wall. Keep a clear heading or
    // look along the most open corridor, without moving the destination.
    const ray = this.camera.getForwardRay(32);
    const surfaces = this.ZoneController.getSurfaceMeshes();
    ray.origin.copyFrom(position);
    let best = -1;
    let target;
    for (let i = -1; i < 8; i++) {
      const yaw = i < 0 ? this.camera.rotation.y : i * Math.PI / 4;
      ray.direction.set(Math.sin(yaw), -0.08, Math.cos(yaw)).normalize();
      const [hit] = this.ZoneController.surfaceIntersections(ray, surfaces);
      const clearance = hit?.hit ? hit.distance : ray.length;
      if (clearance > best) {
        best = clearance;
        target = position.add(ray.direction);
      }
      if (best >= ray.length || (i < 0 && best >= 12)) break;
    }
    this.goTo(position, target);
    // The exact destination can be inside an NPC. Clip the foreground
    // only for this view, without hiding or moving the editable actor.
    if (best >= 12 && Object.values(this.gc.SpawnController.spawns).some((spawn) => {
      const root = spawn.rootNode;
      if (!root?.isEnabled() || Math.hypot(
        root.position.x - position.x, root.position.z - position.z
      ) > 0.5) return false;
      const bounds = spawn.getVisualBounds();
      return bounds && bounds.minimum.y <= position.y && position.y <= bounds.maximum.y;
    })) {
      this.safePointClip = {
        minZ: this.camera.minZ,
        position: position.clone(),
        rotation: this.camera.rotation.clone(),
      };
      this.camera.minZ = Math.max(this.camera.minZ, 2);
    }
  }

  restoreNearPlane() {
    if (this.safePointClip && this.camera) this.camera.minZ = this.safePointClip.minZ;
    this.safePointClip = null;
  }

  focusTerrain({ x, y, z }, normal) {
    if (!this.camera) {
      return;
    }
    const target = new Vector3(x, y, z);
    const offset = this.camera.position.subtract(target);
    const distance = offset.length();
    // From a large outdoor overview show the surrounding terrain first.
    // A second pick, or a pick in a small room, gives the close editing view.
    const context = Math.max(0, distance - 1800) / 24;
    const range = Math.min(512, 12 + context, Math.max(3, distance / 2));
    offset.normalize();
    const raised = offset.clone();
    raised.y = Math.max(0.4, raised.y);
    raised.normalize();
    if (!normal || Vector3.Dot(raised, normal) > 0) offset.copyFrom(raised);

    // A floor picked from above can be visible through the back of a wall.
    // Keep the approach if it fits, otherwise look along the room.
    const surfaces = this.ZoneController.getSurfaceMeshes();
    const ray = this.camera.getForwardRay(range);
    const heading = Math.atan2(offset.x, offset.z);
    // A level approach to a wall fits under low ceilings. Approach floors
    // from above and ceilings from below.
    const slope = 0.4 * (normal?.y ?? 1);
    let best = 0;
    let position;
    for (const turn of [0, 1, -1, 2, -2, 3, -3, 4]) {
      const yaw = heading + turn * Math.PI / 4;
      if (turn === 0) ray.direction.copyFrom(offset);
      else ray.direction.set(Math.sin(yaw), slope, Math.cos(yaw)).normalize();
      // Keep the selected side of a one-sided wall or ceiling in view.
      if (turn && normal && Vector3.Dot(ray.direction, normal) <= 0.05) continue;
      // Start just clear of the triangle we picked.
      ray.origin.copyFrom(target).addInPlace(ray.direction.scale(0.05));
      const [hit] = this.ZoneController.surfaceIntersections(ray, surfaces);
      const reach = hit?.hit ? hit.distance - 0.4 : range;
      if (reach > best) {
        best = reach;
        position = target.add(ray.direction.scale(reach));
        if (reach >= range * 0.9) break;
      }
    }
    this.goTo(position ?? target.add(offset.scale(range)), target);
  }

  restoreView() {
    const view = this.previousView;
    if (!this.camera || !view) {
      return;
    }
    this.rememberView();
    this.wheelPickCache = null;
    this.camera.position.copyFrom(view.position);
    this.camera.rotation.copyFrom(view.rotation);
  }

  dispose() {
    this.play?.exit();
    this.restoreNearPlane();
    this.previousView = null;
    this.clearSelectionView();
    this.pendingWheel = null;
    this.wheelPickCache = null;
    if (this.camera) {
      this.stopCameraMotion();
      this.camera?.removeBehavior(this.#autoRotationBehavior);
      this.camera.dispose();
      this.camera = null;
    }
    this.detachKeyboardMoveObserver();
    this.endDrag();
    this.detachListeners();
    this.isLocked = false;
    this.speedModified = false;
    this.unmodifiedSpeed = null;
    this.movementKeys.clear();
    this.canvasInputActive = false;
  }

  detachListeners() {
    if (!this._listenersAttached) {
      return;
    }
    this._listenersAttached = false;
    document.removeEventListener('pointerlockchange', this.onChangePointerLock);
    document.removeEventListener('keydown', this.keyDownHandler);
    document.removeEventListener('keyup', this.keyUpHandler);
    document.removeEventListener('keypress', this.keyPressHandler);
    if (this.canvas) {
      this.canvas.removeEventListener('wheel', this.scrollHandler);
      this.canvas.removeEventListener('contextmenu', this.contextMenuHandler);
      this.canvas.removeEventListener('pointerdown', this.pointerDownHandler, true);
    }
    document.removeEventListener('contextmenu', this.panelMenuHandler);
    document.removeEventListener('pointermove', this.pointerMoveHandler);
    window.removeEventListener('blur', this.releaseInput);
    document.removeEventListener('pointercancel', this.releaseInput);
    document.removeEventListener('pointerup', this.pointerUpHandler);
    document.removeEventListener('pointerdown', this.globalPointerDownHandler, true);
  }

  constructor() {
    super();
    this.onChangePointerLock = this.onChangePointerLock.bind(this);
    this.keyDownHandler = this.keyDownHandler.bind(this);
    this.keyUpHandler = this.keyUpHandler.bind(this);
    this.keyPressHandler = this.keyPressHandler.bind(this);
    this.scrollHandler = this.scrollHandler.bind(this);
    this.contextMenuHandler = this.contextMenuHandler.bind(this);
    this.panelMenuHandler = this.panelMenuHandler.bind(this);
    this.pointerDownHandler = this.pointerDownHandler.bind(this);
    this.pointerMoveHandler = this.pointerMoveHandler.bind(this);
    this.pointerUpHandler = this.pointerUpHandler.bind(this);
    this.globalPointerDownHandler = this.globalPointerDownHandler.bind(this);
    this.sceneMouseDown = this.sceneMouseDown.bind(this);
    this.sceneMouseUp = this.sceneMouseUp.bind(this);
  }

  contextMenuHandler(event) {
    event.preventDefault();
  }

  // A look that starts on the scene can end over a panel, which would open
  // the browser menu there.
  panelMenuHandler(event) {
    if (performance.now() - (this.lookEnded ?? -Infinity) < 250) event.preventDefault();
  }

  pointerDownHandler(event) {
    const canvas = this.canvas;
    if (!canvas || this.drag || this.isTextInputTarget(event.target) ||
        event.isPrimary === false || event.button < 0 || event.button > 2) return;
    canvas.focus({ preventScroll: true });
    this.canvasInputActive = true;
    if (!this.freeCamera && event.button === 1) {
      event.preventDefault();
      return;
    }
    if (this.SpawnController?.planeDragTarget ||
        (event.button === 0 && this.ZoneController?.pickingRaycast)) return;

    const drag = this.drag = {
      button: event.button, pointerId: event.pointerId,
      startX: event.clientX, startY: event.clientY,
      lastX: event.clientX, lastY: event.clientY,
      moved: false,
    };
    if (event.button === 0 || event.button === 2) {
      // Pick at the press position only after release confirms this wasn't a camera turn.
      drag.onClick = () => {
        if (this.ZoneController?.pickingRaycast || hasScenePopup()) {
          return;
        }
        // A visible actor or billboard need not be pickable by Babylon.
        // Own ordinary clicks here, even if no POINTERDOWN observer ran.
        if (event.button === 0 && this.liveClick) return this.liveClick(event);
        if (!this.play && event.button === 0) {
          this.SpawnController.pickSpawnAt?.(event);
          return;
        }
        canvas.dispatchEvent(new CustomEvent('sage-scene-click', { detail: event }));
      };
    }
    event.preventDefault();
    if (event.button === 1) {
      // Keep the point under the hand at the same depth throughout the pan.
      const point = this.ZoneController.pickZonePoint(event, { objects: true, actors: true });
      const depth = point
        ? Vector3.Dot(point.subtract(this.camera.position), this.camera.getForwardRay().direction)
        : this.camera.speed * 5;
      drag.units = 2 * Math.max(1, depth) * Math.tan(this.camera.fov / 2) / canvas.clientHeight;
    }
    // Capture the pointer instead of requesting pointer lock so camera drags
    // continue past the canvas edges without showing the browser's Esc banner.
    try {
      canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events may not have an active browser pointer ID.
    }
  }

  endDrag() {
    const drag = this.drag;
    this.drag = null;
    if (drag?.button === 2 && drag.moved) this.lookEnded = performance.now();
    this.isLocked = false;
    if (this.canvas && document.pointerLockElement === this.canvas) document.exitPointerLock();
    if (drag && this.canvas?.hasPointerCapture?.(drag.pointerId)) {
      this.canvas.releasePointerCapture(drag.pointerId);
    }
    this.stopCameraMotion();
  }

  releaseInput = () => {
    this.pendingWheel = null;
    this.wheelPickCache = null;
    this.canvasInputActive = false;
    this.endDrag();
    this.movementKeys.clear();
    if (this.speedModified && this.camera) {
      this.camera.speed = clampFlySpeed(this.unmodifiedSpeed ?? this.camera.speed);
    }
    this.speedModified = false;
    this.unmodifiedSpeed = null;
  };

  globalPointerDownHandler(event) {
    if (event.target !== this.canvas) {
      this.releaseInput();
    }
  }

  pointerMoveHandler(event) {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId || !this.camera) return;
    // Chorded mouse buttons only emit pointerup for the last release.
    if (!(event.buttons & BUTTON_MASKS[drag.button])) {
      this.endDrag();
      return;
    }
    if (this.SpawnController?.planeDragTarget ||
        (this.ZoneController?.pickingRaycast && drag.button === 0)) return;
    const hasClient = Number.isFinite(event.clientX) && Number.isFinite(event.clientY) &&
      Number.isFinite(drag.lastX) && Number.isFinite(drag.lastY);
    let dx = hasClient ? event.clientX - drag.lastX : (event.movementX ?? 0);
    let dy = hasClient ? event.clientY - drag.lastY : (event.movementY ?? 0);
    if (!drag.moved && (drag.button === 0 || drag.button === 2)) {
      if (hasClient) {
        dx = event.clientX - drag.startX;
        dy = event.clientY - drag.startY;
      } else {
        dx = drag.dx = (drag.dx ?? 0) + dx;
        dy = drag.dy = (drag.dy ?? 0) + dy;
      }
      if (Math.hypot(dx, dy) <= CLICK_SLOP) {
        return;
      }
    }
    if (hasClient) {
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
    }
    if (!dx && !dy) return;
    drag.moved = true;
    event.preventDefault();
    if (drag.button === 1) {
      this.wheelPickCache = null;
      this._tmpPan.set(-dx, dy, 0);
      this.camera.getDirectionToRef(this._tmpPan, this._tmpPanOffset);
      this.camera.position.addInPlaceFromFloats(
        this._tmpPanOffset.x * drag.units,
        this._tmpPanOffset.y * drag.units,
        this._tmpPanOffset.z * drag.units
      );
      return;
    }

    const sensitivity = 0.0025 * (this.gc.settings?.mouseSensitivity ?? 1);
    const maxPitch = Math.PI / 2 - 0.01;
    this.camera.rotation.y += dx * sensitivity;
    this.camera.rotation.x = Math.max(
      -maxPitch,
      Math.min(maxPitch, this.camera.rotation.x + dy * sensitivity)
    );
  }

  pointerUpHandler(event) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.endDrag();
    if (!drag.moved && event.button === drag.button &&
        Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= CLICK_SLOP) {
      drag.onClick?.();
    }
  }

  stopCameraMotion() {
    if (!this.camera) {
      return;
    }
    const direction = this.camera.cameraDirection;
    if (direction) {
      if (typeof direction.set === 'function') {
        direction.set(0, 0, 0);
      } else {
        direction.x = 0;
        direction.y = 0;
        direction.z = 0;
      }
    }
    const rotation = this.camera.cameraRotation;
    if (rotation) {
      if (typeof rotation.set === 'function') {
        rotation.set(0, 0);
      } else {
        rotation.x = 0;
        rotation.y = 0;
      }
    }
  }

  detachKeyboardMoveObserver() {
    if (this.keyboardMoveObserver && this.keyboardMoveScene) {
      this.keyboardMoveScene.onBeforeRenderObservable.remove(
        this.keyboardMoveObserver
      );
    }
    this.keyboardMoveObserver = null;
    this.keyboardMoveScene = null;
  }

  attachKeyboardMoveObserver() {
    this.detachKeyboardMoveObserver();
    if (!this.currentScene) {
      return;
    }
    this.keyboardMoveScene = this.currentScene;
    this.keyboardMoveObserver =
      this.currentScene.onBeforeRenderObservable.add(() => {
        if (!this.freeCamera) {
          this.play.update((this.gc.frameTime ?? this.engine.getDeltaTime()) / 1000);
          return;
        }
        if (this.pendingWheel) {
          this.applyWheelMovement();
        }
        this.applyKeyboardMovement();
        if (this.selectionView && (
          !this.camera.position.equalsWithEpsilon(this.selectionView.position, 0.05) ||
          !this.camera.rotation.equalsWithEpsilon(this.selectionView.rotation, 0.05)
        )) this.clearSelectionView();
        if (this.safePointClip && (
          !this.camera.position.equalsWithEpsilon(this.safePointClip.position, 0.05) ||
          !this.camera.rotation.equalsWithEpsilon(this.safePointClip.rotation, 0.05)
        )) this.restoreNearPlane();
      });
  }

  isTextInputTarget(target) {
    const tagName = target?.tagName;
    return (
      target?.isContentEditable ||
      tagName === 'INPUT' ||
      tagName === 'TEXTAREA' ||
      tagName === 'SELECT'
    );
  }

  shouldHandleCameraKey(event) {
    if (!this.camera || event?.defaultPrevented || event?.ctrlKey || event?.metaKey ||
        event?.altKey || event?.isComposing || isEditingText(event)) {
      return false;
    }
    // A used button, slider or checkbox keeps focus. It needs only the keys
    // that press it or change its value. Letters still move the camera.
    const interactiveTarget = event.target?.closest?.(
      'button, a, input, [role="button"], [role="menuitem"], [role="tab"], [role="option"]'
    );
    if (interactiveTarget && interactiveTarget !== this.canvas &&
        /^(?: |Enter|Arrow|Home|End|Page)/.test(event.key)) {
      return false;
    }
    if (
      document.querySelector('[role="dialog"], .MuiDialog-root') &&
      document.activeElement !== this.canvas &&
      !this.canvasInputActive
    ) {
      return false;
    }
    return true;
  }

  normalizeMovementKey(key, code = '') {
    switch (`${key}`.toLowerCase()) {
      case 'q':
      case 'keyq':
        return 'descend';
      case 'e':
      case 'keye':
        return 'ascend';
      case 'w':
      case 'keyw':
      case 'arrowup':
      case 'up':
        return 'forward';
      case 's':
      case 'keys':
      case 'arrowdown':
      case 'down':
        return 'backward';
      case 'a':
      case 'keya':
      case 'arrowleft':
      case 'left':
        return 'left';
      case 'd':
      case 'keyd':
      case 'arrowright':
      case 'right':
        return 'right';
      default:
        break;
    }
    if (!code) {
      return '';
    }
    return this.normalizeMovementKey(code, '');
  }

  applyKeyboardMovement(deltaScale = null) {
    if (!this.camera || this.movementKeys.size === 0) {
      return;
    }

    const forward = this._tmpForward;
    const right = this._tmpRight;
    const move = this._tmpMove.set(0, 0, 0);
    this.camera.getDirectionToRef(this._localForward, forward);
    forward.normalize();
    Vector3.CrossToRef(this._worldUp, forward, right);
    right.normalize();

    if (this.movementKeys.has('forward')) {
      move.addInPlace(forward);
    }
    if (this.movementKeys.has('backward')) {
      move.subtractInPlace(forward);
    }
    if (this.movementKeys.has('right')) {
      move.addInPlace(right);
    }
    if (this.movementKeys.has('left')) {
      move.subtractInPlace(right);
    }
    if (this.movementKeys.has('ascend')) move.y++;
    if (this.movementKeys.has('descend')) move.y--;
    if (move.lengthSquared() === 0) {
      return;
    }

    const frameScale =
      deltaScale ??
      Math.max(0.25, Math.min((this.gc?.frameTime ?? this.engine?.getDeltaTime?.() ?? 16) / 16, 4));
    const moveSpeed = clampFlySpeed(this.camera.speed);
    this.camera.position.addInPlace(
      move.normalize().scaleInPlace(moveSpeed * frameScale)
    );
    this.wheelPickCache = null;

    if (window.__spireSagePreview) {
      const stats = {
        effectiveSpeed: moveSpeed,
        frameScale,
        speed: this.camera.speed,
        x: this.camera.position.x,
        y: this.camera.position.y,
        z: this.camera.position.z,
      };
      window.__spireSageCameraStats = stats;
      const now = Date.now();
      if (!this.lastPreviewMoveLogAt || now - this.lastPreviewMoveLogAt > 1000) {
        this.lastPreviewMoveLogAt = now;
        console.log('[SageCamera] movement', JSON.stringify(stats));
      }
    }
  }

  scrollHandler(event) {
    if (!this.camera || !event.deltaY || event.ctrlKey || event.metaKey) {
      return;
    }
    event.preventDefault();
    if (!this.freeCamera) {
      if (this.play.paused) {
        return;
      }
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.canvas.clientHeight : 1;
      this.play.zoom(event.deltaY * units * 0.04);
      return;
    }
    if (this.SpawnController?.planeDragTarget) {
      return;
    }
    if (!window.__spireSagePreview || !this.ZoneController?.zoneLoaded) {
      this.camera.position.addInPlace(this.camera.getForwardRay().direction.scale(-50 * Math.sign(event.deltaY)));
      return;
    }
    // A trackpad can emit many events per frame. Only pick the scene once.
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.canvas.clientHeight : 1;
    const rect = this.isLocked && this.canvas.getBoundingClientRect();
    this.pendingWheel = {
      clientX: rect ? rect.left + rect.width / 2 : event.clientX,
      clientY: rect ? rect.top + rect.height / 2 : event.clientY,
      delta  : (this.pendingWheel?.delta ?? 0) + event.deltaY * units,
    };
  }

  applyWheelMovement() {
    const event = this.pendingWheel;
    this.pendingWheel = null;
    if (!this.camera || !event.delta || this.SpawnController?.planeDragTarget) {
      return;
    }
    const steps = Math.min(3, Math.max(-3, event.delta / 100));
    // Zooming straight along the ray to the picked world point keeps that point
    // under the same cursor pixel while camera rotation is unchanged. Reuse the
    // pick across consecutive wheel-inertia frames to avoid 60fps full-zone picks.
    const now = performance.now();
    const cache = this.wheelPickCache;
    const rot = this.camera.rotation;
    let point;
    if (
      cache &&
      cache.point !== null &&
      now - cache.time < 250 &&
      now - cache.createdAt < 400 &&
      Math.abs(cache.clientX - event.clientX) <= 2 &&
      Math.abs(cache.clientY - event.clientY) <= 2 &&
      Math.abs(cache.rotX - rot.x) < 1e-4 &&
      Math.abs(cache.rotY - rot.y) < 1e-4
    ) {
      point = cache.point;
      cache.time = now;
    } else {
      point = this.ZoneController.pickZonePoint(event, { objects: true, actors: true });
      this.wheelPickCache = point ? {
        clientX  : event.clientX,
        clientY  : event.clientY,
        rotX     : rot.x,
        rotY     : rot.y,
        point    : point.clone(),
        time     : now,
        createdAt: now,
      } : null;
    }
    if (!point) {
      const amount = -steps * clampFlySpeed(this.camera.speed) * 5;
      this.camera.getDirectionToRef(this._localForward, this._tmpForward);
      this.camera.position.addInPlaceFromFloats(
        this._tmpForward.x * amount,
        this._tmpForward.y * amount,
        this._tmpForward.z * amount
      );
      return;
    }
    // Zoom toward the pointer, taking smaller steps as we approach its surface.
    point.subtractToRef(this.camera.position, this._tmpWheelRay);
    const distance = this._tmpWheelRay.length();
    if (distance < 0.001) {
      return;
    }
    const next = Math.max(Math.min(2, distance), distance * Math.exp(steps * 0.2));
    const scale = 1 - next / distance;
    this.camera.position.addInPlaceFromFloats(
      this._tmpWheelRay.x * scale,
      this._tmpWheelRay.y * scale,
      this._tmpWheelRay.z * scale
    );
  }

  #autoRotationBehavior = null;
  #rotating = false;
  #rotateSpeed = 0.5;
  ensureAutoRotationBehavior() {
    if (!this.#autoRotationBehavior) {
      this.#autoRotationBehavior = new BABYLON.AutoRotationBehavior();
    }
    return this.#autoRotationBehavior;
  }
  rotate(rotate, speed = 0.5) {
    const autoRotationBehavior = this.ensureAutoRotationBehavior();
    this.#rotating = rotate;
    this.#rotateSpeed = speed;
    autoRotationBehavior.idleRotationSpeed = speed;
    autoRotationBehavior.zoomStopsAnimation = false;
    autoRotationBehavior.idleRotationSpinupTime = 1;
    autoRotationBehavior.idleRotationWaitTime = 1;
    if (rotate) {
      autoRotationBehavior.attach(this.camera);
    } else {
      autoRotationBehavior.detach();
    }
  }

  setRotationSpeed(speed) {
    if (this.#autoRotationBehavior) {
      this.#autoRotationBehavior.idleRotationSpeed = speed;
    }
  }

  swapCharacterSelectView(view) {
    this.camera.position.set(view.position.x, view.position.y, view.position.z);
    this.camera.rotation.set(view.rotation.x, view.rotation.y, view.rotation.z);
  }

  onChangePointerLock = () => {
    if (document.pointerLockElement === this.canvas) {
      if (this.drag?.button !== 2) document.exitPointerLock();
      else this.isLocked = true;
    } else if (this.isLocked) {
      this.releaseInput();
    }
  };

  keyDownHandler = (e) => {
    if (!this.freeCamera) {
      if (this.play.paused) {
        if (!e.repeat && this.editorPanelOpen && this.play.pauses.size === 1 &&
            this.shouldHandleCameraKey(e) && !hasScenePopup() &&
            (this.normalizeMovementKey(e.key, e.code) || e.key === ' ')) {
          this.play.resumeWalking?.();
        }
        if (this.play.paused) return;
      }
      // A dismissed dialog can still be fading out. Only the current tool
      // owns these shortcuts, regardless of lingering transition elements.
      if (e.defaultPrevented || (['Escape', 'r', 'R', 'f', 'F'].includes(e.key) &&
          (this.play.placing || this.editorPanelOpen || document.querySelector('.sage-encounter')))) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        this.play.exit();
      } else if (this.shouldHandleCameraKey(e)) {
        const move = this.normalizeMovementKey(e.key, e.code);
        if (move || [' ', 'Shift', 'r', 'R', 'f', 'F'].includes(e.key)) {
          e.preventDefault();
        }
        // A held key can keep repeating across a panel, blur or mode
        // change. Only a fresh press may resume input after releaseInput.
        if (e.repeat) {
          return;
        }
        if (e.key.toLowerCase() === 'f') {
          this.play.useDoor();
        }
        if (e.key === ' ') {
          this.movementKeys.add('surface');
          this.play.player.jump();
        }
        if (move) {
          this.movementKeys.add(move);
        }
        if (e.key === 'Shift') {
          this.movementKeys.add('sprint');
        }
        if (e.key.toLowerCase() === 'r') {
          this.play.reset();
        }
      }
      return;
    }
    if (e.key === 'Escape' && this.drag) {
      if (!this.ZoneController?.pickingRaycast) e.preventDefault();
      this.releaseInput();
      return;
    }
    const movementKey = this.normalizeMovementKey(e.key, e.code);
    if (movementKey && this.shouldHandleCameraKey(e)) {
      e.preventDefault();
      if (!e.repeat && !this.movementKeys.has(movementKey)) {
        this.movementKeys.add(movementKey);
        this.applyKeyboardMovement(1);
      }
      return;
    }

    if (e.key === ' ' && this.shouldHandleCameraKey(e)) {
      e.preventDefault();
      // Keep the editor's repeated upward nudges only for an active hold.
      if (!e.repeat || this.movementKeys.has('surface')) {
        this.movementKeys.add('surface');
        this.camera.position.y += 5;
        this.wheelPickCache = null;
      }
    }
    if (e.key === 'Shift' && !e.repeat && !this.speedModified && !this.ZoneController?.activeMeshEditCleanup &&
        this.shouldHandleCameraKey(e)) {
      this.speedModified = true;
      this.unmodifiedSpeed = clampFlySpeed(this.camera.speed);
      this.camera.speed = clampFlySpeed(
        this.unmodifiedSpeed * CAMERA_SPEED_BOOST_MULTIPLIER
      );
    }
  };

  keyUpHandler = (e) => {
    // macOS reports no release for a key let go while Command is held.
    if (e.key === 'Meta') this.releaseInput();
    if (e.key === ' ') {
      this.movementKeys.delete('surface');
    }
    if (this.play && e.key === 'Shift') this.movementKeys.delete('sprint');
    const movementKey = this.normalizeMovementKey(e.key, e.code);
    if (movementKey) {
      this.movementKeys.delete(movementKey);
      this.stopCameraMotion();
    }
    if (e.key === 'Shift' && this.speedModified) {
      this.speedModified = false;
      this.camera.speed = clampFlySpeed(this.unmodifiedSpeed ?? this.camera.speed);
      this.unmodifiedSpeed = null;
      this.stopCameraMotion();
    }
  };

  keyPressHandler = (e) => {
    if (this.play || e.repeat) {
      return;
    }
    const movementKey = this.normalizeMovementKey(e.key, e.code);
    if (!movementKey || !this.shouldHandleCameraKey(e)) {
      return;
    }
    e.preventDefault();
    if (this.movementKeys.has(movementKey)) {
      return;
    }
    this.movementKeys.add(movementKey);
    this.applyKeyboardMovement(1);
    this.movementKeys.delete(movementKey);
    this.stopCameraMotion();
  };

  /**
   * @param {MouseEvent}e
   */
  sceneMouseDown(e) {
    this.pointerDownHandler(e);
  }

  sceneMouseUp() {
    this.endDrag();
    this.rotate(this.#rotating, this.#rotateSpeed);
  }

  createModelCamera = () => {
    this.camera = new ArcRotateCamera(
      '__camera__',
      Tools.ToRadians(45),
      Tools.ToRadians(45),
      10,
      new Vector3(15, 5, 0.6),
      this.currentScene
    );

    this.camera.attachControl(this.canvas);
    this.camera.panningSensibility = 1000;
    this.camera.wheelPrecision = 25;
    const autoRotationBehavior = this.ensureAutoRotationBehavior();
    // Assume camera is your ArcRotateCamera instance.

    // Set the idle rotation speed (in radians per millisecond).
    autoRotationBehavior.idleRotationSpeed = 0.001; // Adjust as needed

    // Optionally, adjust other properties:
    autoRotationBehavior.zoomStopsAnimation = false; // Example setting

    // Attach the behavior to the camera.
    this.camera.addBehavior(autoRotationBehavior);
  };

  /**
   *
   * @param {import('@babylonjs/core').Vector3} position
   * @returns
   */
  createCamera = (position) => {
    if (!position) {
      const { safe_x, safe_y, safe_z } = this.state.zoneInfo ?? {};
      const safePoint = [safe_x, safe_y, safe_z].map(Number);
      position = safePoint.every((coordinate) => Number.isFinite(coordinate))
        ? eqtoBabylonVector(...safePoint)
        : new Vector3(0, 250, 0);
    }
    if (!window.__spireSagePreview && sessionStorage.getItem('cam-loc')) {
      const { x, y, z } = JSON.parse(sessionStorage.getItem('cam-loc'));
      position = new Vector3(x, y, z);
    }
    position.y += 2;
    this.camera = new UniversalCamera(
      '__camera__',
      position,
      this.currentScene
    );
    this.camera.setTarget(position.add(new Vector3(0, 0, 1)));
    this.camera.inertia = 0;
    this.camera.touchAngularSensibility = 5000;
    this.camera.ellipsoid = new Vector3(4, 4.5, 2);
    this.camera.checkCollisions = false;
    if (window.__spireSagePreview) {
      this.camera.inputs?.clear?.();
    } else {
      this.camera.attachControl(this.canvas, true);
    }
    this.camera.keysUp = [];
    this.camera.keysDown = [];
    this.camera.keysRight = [];
    this.camera.keysLeft = [];
    this.camera.keysUpward = [];
    this.camera.speed = clampFlySpeed();
    this.canvas.tabIndex = this.canvas.tabIndex >= 0 ? this.canvas.tabIndex : 0;
    this.canvas.style.touchAction = 'none';
    this.detachListeners();
    this._listenersAttached = true;
    document.addEventListener('keydown', this.keyDownHandler);
    document.addEventListener('keyup', this.keyUpHandler);
    document.addEventListener('keypress', this.keyPressHandler);
    this.canvas.addEventListener('wheel', this.scrollHandler);
    this.canvas.addEventListener('contextmenu', this.contextMenuHandler);
    // Start the gesture before Babylon offers it to waypoint and spawn tools.
    this.canvas.addEventListener('pointerdown', this.pointerDownHandler, true);
    document.addEventListener('contextmenu', this.panelMenuHandler);
    document.addEventListener('pointermove', this.pointerMoveHandler);
    window.addEventListener('blur', this.releaseInput);
    document.addEventListener('pointercancel', this.releaseInput);
    document.addEventListener('pointerup', this.pointerUpHandler);
    document.addEventListener('pointerdown', this.globalPointerDownHandler, true);
    this.attachKeyboardMoveObserver();

    document.addEventListener('pointerlockchange', this.onChangePointerLock);
  };
}

export const cameraController = new CameraController();
