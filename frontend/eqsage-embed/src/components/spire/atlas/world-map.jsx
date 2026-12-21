import React, { useEffect, useMemo, useState } from 'react';
import { assetUrl } from '../../../embed-config';
import { prewarmBundledManifest } from './bundled-terrain.js';
import { worldPins, regions, plate, zoneId, zoneName } from './world.js';
import { project, onScreen, labelSpace, nearestPin, pinPosition, worldBounds } from './projection.js';
import { useMapNavigation } from './use-map-navigation.js';
import { Rose, ZoomTools } from './tools';

const plateUrl = assetUrl('static/atlas/norrath.webp');
const seaUrl = assetUrl('static/atlas/terrain.webp');

export function WorldMap({ zones, choose, active, memory, filter, close }) {
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => prewarmBundledManifest(), 150);
    return () => clearTimeout(timer);
  }, []);
  const pins = useMemo(() => worldPins(zones, active, filter), [zones, filter, active]);
  const nav = useMapNavigation({
    world: true, bounds: worldBounds, memory, onTap: close,
    onZoomIn(f, point) {
      const pin = nearestPin(pins, f, point, Math.max(53, Math.min(108, f.scale * 38)));
      if (!pin) {
        return false;
      }
      choose(pin.zone, pin.live?.instance);
      return true;
    },
  });
  const { frame: f } = nav;
  const reserve = labelSpace();
  const upperLeft = project(f, { x: 0, y: 0 });
  const simple = f.scale < 0.55;
  return <>
    <div {...nav.bind} className={`atlas-plane atlas-world${nav.dragging ? ' panning' : ''}`}
      role="region" aria-label="Norrath" tabIndex={0}>
      {(f.width > f.scale * plate.width + 1 || f.height > f.scale * plate.height + 1 ||
        upperLeft.x > 1 || upperLeft.y > 1 || upperLeft.x + f.scale * plate.width < f.width - 1 ||
        upperLeft.y + f.scale * plate.height < f.height - 1) &&
        <div className="atlas-sea" style={{ backgroundImage: `url(${seaUrl})` }} />}
      {simple && f.zoom < 1.15 && f.height > f.width * 1.18 && <h1 className="atlas-world-title">Norrath</h1>}
      <img className={`atlas-plate${ready ? ' ready' : ''}`} alt="" src={plateUrl}
        onLoad={() => setReady(true)} onError={() => setFailed(true)} draggable={false}
        style={{ width    : plate.width, height   : plate.height,
          transform: `translate3d(${upperLeft.x}px,${upperLeft.y}px,0) scale(${f.scale})` }} />
      {failed && <div role="alert" className="atlas-chrome atlas-error">World illustration unavailable</div>}
      {f.zoom < 1.8 && regions.map(region => {
        const p = project(f, region);
        if (!onScreen(f, p, 100)) {
          return null;
        }
        reserve(p.x, p.y, (simple ? 12 : 22) * region.name.length, 57);
        return <button type="button" className="atlas-continent" key={region.name} style={{ left: p.x, top: p.y }}
          onClick={() => nav.travel({ ...region, zoom: Math.max(region.zoom, Math.min(5, 1.35 / f.fit)) })}>
          {region.name}
        </button>;
      })}
      {pins.map(pin => {
        const p = pinPosition(f, pin);
        const live = pin.live;
        const eligible = f.zoom >= 1.8 || (!simple && pin.major) || filter.length > 0;
        if ((!live && !eligible) || !onScreen(f, p, 18)) {
          return null;
        }
        const detailed = pin.tier === 0 || f.scale >= (pin.tier === 1 ? 1.05 : 1.7) || filter.length;
        if (!live && (!detailed && f.zoom < 1.8)) {
          return null;
        }
        const title = pin.title;
        const text = (live || detailed) && reserve(p.x, p.y + 9, 24 + title.length * 7.8, 40);
        const label = zoneName(pin.zone) + (live ? ` · ${live.players}${live.players === 1 ? ' player' : ' players'}` : '');
        return <button type="button" key={zoneId(pin.zone)} title={label} aria-label={label}
          className={`atlas-pin tier-${pin.tier}${live ? ' populated' : ''}${text ? ' named' : ''}`}
          style={{ left: p.x, top: p.y }} onClick={() => choose(pin.zone, live?.instance)}>
          <i>{live?.players}</i><span>{title}</span>
        </button>;
      })}
    </div>
    <Rose />
    <ZoomTools world nav={nav} />
  </>;
}
