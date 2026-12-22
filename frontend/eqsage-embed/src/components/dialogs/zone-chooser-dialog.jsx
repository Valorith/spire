import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as keyval from 'idb-keyval';
import { useConfirm } from 'material-ui-confirm';
import { PermissionStatusTypes } from 'sage-core/hooks/permissions';
import { useMainContext } from '../main/context';
import { AboutDialog } from './about-dialog';
import { assetUrl } from '../../embed-config';
import { Atlas } from '../spire/atlas/atlas';
import { zoneKey } from '../spire/atlas/world.js';

function catalogRows(rows) {
  return Array.isArray(rows) ? rows.filter(z => typeof z?.short_name === 'string' && z.short_name.trim() &&
    (z.long_name == null || typeof z.long_name === 'string')) : [];
}

async function loadCatalog(Spire, signal) {
  if (Spire?.Zones && Spire.mayReadZoneData?.('zones') !== false) {
    try {
      const rows = catalogRows(await Spire.Zones.getZones());
      if (rows.length) return rows;
    } catch (error) {
      console.warn('Could not load zones from Spire', error);
    }
  }
  const response = await fetch(assetUrl('static/zoneData.json'), { signal });
  if (!response.ok) throw new Error('Zone catalog unavailable');
  return catalogRows(await response.json());
}

export const ZoneChooserDialog = () => {
  const {
    atlas, Spire, zones, setZones, setSelectedZone, setZoneDialogOpen, setModelExporter,
    recentList, setRecentList, rootFileSystemHandle, permissionStatus, requestPermissions, setRequestDirectory,
    onFolderSelected, verifyPermission,
  } = useMainContext();
  const [loading, setLoading] = useState(!zones.length);
  const [unavailable, setUnavailable] = useState(false);
  const [about, setAbout] = useState(false);
  const [granting, setGranting] = useState(false);
  const grantingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  const confirm = useConfirm();
  const preview = !atlas.current.previewed && window.__spireSagePreviewZone;
  const root = permissionStatus === PermissionStatusTypes.Ready ? rootFileSystemHandle : null;
  const clientStatus = {
    state   : root ? 'ready'
      : permissionStatus === PermissionStatusTypes.NeedRefresh ? 'permission'
      : permissionStatus === PermissionStatusTypes.ApiUnavailable ? 'unavailable'
      : 'unlinked',
    name    : rootFileSystemHandle?.name || '',
    granting,
  };
  const grantClientAccess = useCallback(async () => {
    if (grantingRef.current) {
      return;
    }
    if (permissionStatus === PermissionStatusTypes.NeedRefresh && rootFileSystemHandle) {
      grantingRef.current = true;
      setGranting(true);
      try {
        const granted = await requestPermissions(rootFileSystemHandle);
        if (granted || !mountedRef.current) return;
      } catch {
        if (!mountedRef.current) return;
      } finally {
        grantingRef.current = false;
        if (mountedRef.current) setGranting(false);
      }
    }
    if (mountedRef.current) {
      setRequestDirectory(true);
    }
  }, [permissionStatus, rootFileSystemHandle, requestPermissions, setRequestDirectory]);

  useEffect(() => {
    // A folder can be moved or its access withdrawn while a zone is open.
    // Say so on the map before the next zone fails to load.
    const verify = () => {
      if (!document.hidden) void verifyPermission?.();
    };
    verify();
    document.addEventListener('visibilitychange', verify);
    return () => document.removeEventListener('visibilitychange', verify);
  }, [verifyPermission]);

  useEffect(() => {
    if (zones.length) return;
    const abort = new AbortController();
    const { signal } = abort;
    loadCatalog(Spire, signal).then(catalog => {
      if (!catalog.length) throw new Error('Empty catalog');
      if (!signal.aborted) {
        setUnavailable(false);
        setZones(catalog);
      }
    }).catch(() => {
      if (!signal.aborted) setUnavailable(true);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => abort.abort();
  }, [Spire, setZones, zones.length]);

  const openZone = useCallback((zone, point = null, mode = 'edit', liveInstance = null) => {
    if (!zone?.short_name) return;
    const key = zoneKey(zone);
    if (key !== zoneKey(atlas.current.plan?.zone)) atlas.current.plan = { zone };
    // The scene must obtain its own roster and grants. Never carry an actor
    // token, a GM selection or a follow command across subscriptions.
    atlas.current.arrival = point ? {
      key, x: point.x, y: point.y, z: point.z, play: mode === 'play', liveInstance,
    } : null;
    if (zone.id !== -1) {
      setRecentList(prev => [zone, ...prev.filter(item => zoneKey(item) !== key)].slice(0, 10));
    }
    // The main provider waits for directory access before importing Babylon.
    setSelectedZone(zone);
    setZoneDialogOpen(false);
  }, [atlas, setSelectedZone, setRecentList, setZoneDialogOpen]);

  useEffect(() => {
    if (!preview || !zones.length) return;
    atlas.current.previewed = true;
    const zone = zones.find(z => z.short_name === preview);
    if (zone) openZone(zone);
  }, [atlas, preview, openZone, zones]);

  const openModelReview = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('sageModelReview', '1');
    window.history.replaceState(window.history.state, '', url);
    setModelExporter(true);
    setZoneDialogOpen(false);
  };

  const unlink = async () => {
    try {
      await confirm({ confirmationText: 'Unlink', title: 'Unlink EQ Directory' });
    } catch {
      return;
    }
    if (window.electronAPI && window.electronFS) {
      if (window.electronAPI.unlinkEqDirectory) await window.electronAPI.unlinkEqDirectory();
      else localStorage.removeItem('eqdir');
    } else await keyval.del('eqdir');
    window.location.reload();
  };

  return <>
    <Atlas atlas={atlas} Spire={Spire} zones={zones} root={root}
      clientStatus={clientStatus} grantClientAccess={grantClientAccess}
      loading={loading && !zones.length} unavailable={unavailable} liveEnabled={!preview}
      recent={recentList} removeRecent={key => setRecentList(list => list.filter(item => zoneKey(item) !== key))}
      openZone={openZone} modelReview={openModelReview} about={() => setAbout(true)}
      directory={root ? unlink : permissionStatus === PermissionStatusTypes.NeedRefresh
        ? () => void onFolderSelected() : () => setRequestDirectory(true)} />
    {about && <AboutDialog open setOpen={setAbout} />}
  </>;
};
