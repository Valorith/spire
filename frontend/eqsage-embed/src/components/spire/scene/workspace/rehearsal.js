import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.core.js';
import { gameController } from '../../../../viewer/controllers/GameController';
import { patrolRoute, patrolSample } from '../../../../viewer/helpers/patrol';
import { doorChain, indexDoors, teleport } from '../../../../viewer/helpers/doorLinks';
import { spawnPreviewEntry, spawnYaw } from '../../../../viewer/helpers/spawnPlacement';
import { available, doorAccess, insideTrap, rangeContacts, testTrap } from '../../../../viewer/helpers/playScenario';
import { arrows, elevated, guide, legIssue } from './route-guide';

const active = (row, settings) => !settings.rules || available(row, settings);
const label = entity => entity.npc.name?.replace(/^#/, '').replaceAll('_', ' ') || '#' + entity.row.id;
const effects = ['Spell', 'Alarm', 'Mystic spawn', 'Bandit spawn', 'Damage'];

// Walk short, unobstructed legs within a roam box, returning to the home
// point between them. Server pathfinding and combat scripts do not run here.
function roam(row, home, zone, surfaces) {
  const g = row.spawngroup;
  if (!g || !(g.max_x > g.min_x && g.max_y > g.min_y)) return [];
  const base = { x: home.z, y: home.x, z: home.y, heading: row.heading, pause: 1 };
  const radius = Math.min(35, g.dist > 0 ? g.dist : 20);
  const clamp = (a, x, b) => Math.max(a, Math.min(x, b));
  const points = [base];
  for (let i = 0; i < 4; i++) {
    const t = row.id * 2.39996 + i * Math.PI / 2;
    const x = clamp(g.min_x, home.z + Math.cos(t) * radius, g.max_x);
    const y = clamp(g.min_y, home.x + Math.sin(t) * radius, g.max_y);
    const hit = zone.pickVisibleSurface(new Ray(new Vector3(y, home.y + 4, x), Vector3.Down(), 9), surfaces);
    if (!hit || legIssue(home, hit.pickedPoint, zone, surfaces)) continue;
    points.push({ x, y, z: hit.pickedPoint.y, heading: -1, pause: Math.min(10, (g.delay || 1000) / 1000) }, base);
  }
  return points;
}

function motion(row, npc, actor, zone, surfaces) {
  const actors = gameController.SpawnController;
  const root = actor.rootNode;
  const ground = actors.getSpawnGroundY(actor);
  const position = root.position.clone(), yaw = root.rotation.y;
  const instance = actor.instance?.position.clone();
  const oldY = root.metadata?.spawnGroundY;
  const routePoints = row.pathgrid > 0 ? [...(row.grid || [])].sort((a,b) => a.number - b.number) :
    roam(row, new Vector3(position.x, ground, position.z), zone, surfaces);
  if (routePoints.length < 2) return null;
  const type = routePoints[0].grid?.type ?? 3;
  const route = patrolRoute(routePoints, type, Math.max(1, (npc.walkspeed || 0.7) * 9), true);
  if (!route.duration) return null;
  const groups = actor.animationGroups || [];
  const playing = groups.filter(g => g.isPlaying);
  const walk = groups.find(g => /^(l01$|walk|.*[_-]walk[_-])/i.test(actor.getAnimationBaseName(g)));
  const idle = actor.getPreferredVisualAnimationGroup();
  let current;
  if (walk) playing.forEach(g => g.stop());
  const ring = y => {
    if (actors.targetRing?.metadata?.spawnId === row.id) {
      actors.targetRing.position.set(root.position.x, y + 0.08, root.position.z);
    }
  };
  return {
    actor,
    step(time) {
      if (root.isDisposed()) return;
      const sample = patrolSample(route, time % route.duration);
      root.position.set(sample.y, sample.z + position.y - ground, sample.x);
      actor.instance?.position.copyFrom(root.position);
      root.rotation.y = spawnYaw(sample.heading);
      root.metadata.spawnGroundY = sample.z;
      ring(sample.z);
      const next = sample.moving ? walk : idle;
      if (walk && current !== next) {
        current?.stop();
        next?.start(true);
        current = next;
      }
    },
    restore() {
      if (root.isDisposed()) return;
      current?.stop();
      if (walk) playing.forEach(g => g.start(true));
      root.position.copyFrom(position);
      if (instance) actor.instance?.position.copyFrom(instance);
      root.rotation.y = yaw;
      root.metadata.spawnGroundY = oldY;
      ring(ground);
    },
  };
}

const quiet = { events: [], names: [], aggro: 0, assist: 0, moving: 0, message: '' };

export class Rehearsal {
  state = quiet;
  listeners = new Set();
  subscribe = callback => { this.listeners.add(callback); return () => this.listeners.delete(callback); };
  snapshot = () => this.state;
  publish(values) {
    this.state = { ...this.state, ...values };
    this.listeners.forEach(listener => listener());
  }

  constructor(settings, ring) {
    this.settings = settings;
    this.ring = ring;
    this.routes = new Map();
    this.skipped = new Set();
    this.inside = new Set();
    this.cooldown = new Map();
    this.clock = 0;
    this.nextScan = 0;
    if (settings?.locks) this.doorTest = this.checkDoor;
  }

  records(spawns, doors, traps) {
    this.spawns = spawns;
    this.numbers = indexDoors(doors);
    this.traps = traps || [];
    this.skipped.clear();
    this.nextScan = 0;
  }

  alert(message) {
    this.expires = this.clock + 4;
    this.publish({ message, events: [message, ...this.state.events].slice(0, 12) });
  }

  checkDoor = (row, opening) => {
    const prefix = 'Door #' + row.doorid + ' · ';
    if (!active(row, this.settings)) {
      this.alert(prefix + 'Outside scenario');
      return { allowed: false };
    }
    const access = opening ? doorAccess(row, this.settings, this.ring) : { allowed: true, reason: 'Closed' };
    if (!access.allowed) {
      this.alert(prefix + 'Locked · ' + access.reason);
      return access;
    }
    const { links, problem } = doorChain(row, this.numbers);
    const linked = new Set(links.filter(d => active(d, this.settings)).map(d => d.id));
    const destination = teleport(row) ? ' → ' + (row.dest_zone || 'Missing zone') : '';
    this.alert(prefix + access.reason + destination + (problem ? ' · ' + problem : linked.size ? ' · ' + linked.size + ' linked' : ''));
    return { ...access, linked };
  };

  clearGuides() {
    this.red?.();
    this.blue?.();
    this.red = this.blue = null;
  }

  pause() {
    for (const route of this.routes.values()) route.restore();
    this.routes.clear();
    this.skipped.clear();
    this.clearGuides();
    this.nextScan = 0;
  }

  restart() {
    this.pause();
    this.ring.clear();
    this.inside.clear();
    this.cooldown.clear();
    this.contacts = null;
    this.clock = 0;
    this.nextTrap = 0;
    this.publish(quiet);
  }

  scan(feet) {
    const { SpawnController: actors, ZoneController: zone } = gameController;
    const seen = new Set();
    const entities = [];
    const candidates = [];
    for (const row of this.spawns) {
      const actor = actors.spawns[row.id];
      const root = actor?.rootNode;
      if (!root?.isEnabled() || root.isDisposed()) continue;
      const dist = (row.x - feet.z) ** 2 + (row.y - feet.x) ** 2 + (row.z - feet.y) ** 2;
      if (dist > 350 ** 2 && Vector3.DistanceSquared(root.position, feet) > 350 ** 2) continue;
      const npc = spawnPreviewEntry(row.spawnentries, actor.spawnEntry.npcTypeId)?.npc_type;
      if (!npc) continue;
      const point = root.position.clone();
      point.y = actors.getSpawnGroundY(actor);
      entities.push({ row, point, npc, dist });
      if (!this.settings.movement || !row.pathgrid && !(row.spawngroup?.max_x > row.spawngroup?.min_x)) continue;
      seen.add(row.id);
      if (this.routes.get(row.id)?.actor !== actor && !this.skipped.has(row.id)) candidates.push({ row, npc, actor, dist });
    }
    for (const [id, route] of this.routes) {
      if (!seen.has(id) || route.actor !== actors.spawns[id]) {
        route.restore();
        this.routes.delete(id);
      }
    }
    if (!candidates.length && !this.settings.ranges) return;
    const surfaces = zone.getSurfaceMeshes(null, true);
    // Limit geometry queries per frame on large outdoor maps.
    for (const { row, npc, actor } of candidates.sort((a,b) => a.dist - b.dist).slice(0, 3)) {
      if (this.routes.size >= 40) break;
      const route = motion(row, npc, actor, zone, surfaces);
      if (route) this.routes.set(row.id, route);
      else this.skipped.add(row.id);
    }
    if (!this.settings.ranges) return;
    const sight = (a, b) => {
      const delta = b.subtract(a);
      const distance = delta.length();
      if (distance < 0.5) return true;
      const hit = zone.pickVisibleSurface(new Ray(elevated(a, 3), delta.normalize(), distance), surfaces);
      return !hit || hit.distance >= distance - 0.1;
    };
    const { aggro, assist } = rangeContacts(entities.sort((a,b) => a.dist - b.dist).slice(0, 96), feet, sight);
    this.clearGuides();
    const red = aggro.slice(0, 8).flatMap(e => arrows(elevated(e.point, 0.42), elevated(feet, 0.42)));
    const blue = assist.slice(0, 8).flatMap(e => arrows(elevated(e.peer.point, 0.42), elevated(e.from.point, 0.42)));
    this.red = guide(zone.scene, 'aggro-contact', red, '#ff835e');
    this.blue = guide(zone.scene, 'assist-contact', blue, '#48ddff');
    const key = e => e.row.id + ':' + e.npc.id + ':' + e.npc.name;
    const ids = aggro.map(key).join(',') + '/' + assist.map(a => key(a.peer)).join(',');
    if (ids !== this.contacts) {
      this.contacts = ids;
      this.publish({ aggro: aggro.length, assist: assist.length,
        names: [...aggro.map(e => 'Aggro · ' + label(e)), ...assist.map(e => 'Assist · ' + label(e.peer))].slice(0, 12) });
    }
  }

  update(seconds, feet) {
    this.clock += seconds;
    if (this.state.message && this.clock > this.expires) this.publish({ message: '' });
    if (this.settings.traps && !(this.nextTrap > this.clock)) {
      this.nextTrap = this.clock + 0.25;
      for (const row of this.traps) {
        if (!active(row, this.settings) || !insideTrap(row, feet)) {
          this.inside.delete(row.id);
          continue;
        }
        if (this.inside.has(row.id) || this.cooldown.get(row.id) > this.clock) continue;
        this.inside.add(row.id);
        if (!testTrap(row, feet)) continue;
        this.cooldown.set(row.id, this.clock + (row.respawn_time || 0));
        const effect = effects[row.effect] || 'Effect #' + row.effect;
        this.alert('Trap #' + row.id + ' · ' + effect + (row.effectvalue ? ' ' + row.effectvalue : ''));
      }
    }
    if (this.nextScan <= this.clock && (this.settings.movement || this.settings.ranges)) {
      this.nextScan = this.clock + 0.35;
      this.scan(feet);
      if (this.state.moving !== this.routes.size) this.publish({ moving: this.routes.size });
    }
    for (const route of this.routes.values()) route.step(this.clock);
  }
}
