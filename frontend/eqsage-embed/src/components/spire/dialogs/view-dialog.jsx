import React, { useState } from 'react';
import { Button, Stack, TextField } from '@mui/material';
import { CommonDialog } from './common';
import { useMainContext } from '../../main/context';
import { babylonToEqVector, eqtoBabylonVector } from '../../../viewer/util/vector';

const validPoint = (values) =>
  values.every((value) => value !== null && String(value).trim() !== '' && Number.isFinite(Number(value)));

export function ViewDialog({ onClose }) {
  const { gameController, zones, selectedZone } = useMainContext();
  const controller = gameController.CameraController;
  const [coords, setCoords] = useState(() => {
    const { x, y, z } = controller.camera.position;
    return babylonToEqVector(x, y, z).asArray().map((value) => String(Number(value.toFixed(3))));
  });
  const zone = zones.find((row) => row.id === selectedZone.id) ?? selectedZone;
  const safe = [zone.safe_x, zone.safe_y, zone.safe_z];
  const finish = (commit) => {
    if (commit) {
      if (!validPoint(coords)) {
        return;
      }
      controller.goTo(eqtoBabylonVector(...coords.map(Number)));
    }
    onClose();
  };

  return (
    <CommonDialog title="Camera" fullWidth maxWidth="sm" cancelButton doneText="Go to"
      doneDisabled={!validPoint(coords)} onClose={finish}>
      <Stack direction="row" spacing={1} sx={{ my: 2 }}>
        {['X', 'Y', 'Z'].map((axis, index) => (
          <TextField key={axis} size="small" type="number" label={axis} value={coords[index]}
            inputProps={{ step: 'any' }} onChange={({ target }) => {
              const next = target.value;
              setCoords((prev) => prev.map((value, i) => i === index ? next : value));
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              finish(true);
            }} />
        ))}
      </Stack>
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" justifyContent="space-between">
        <Button disabled={!controller.previousView} onClick={() => {
          controller.restoreView();
          onClose();
        }}>Previous view</Button>
        <Button disabled={!validPoint(safe)} onClick={() => {
          const point = eqtoBabylonVector(...safe.map(Number));
          point.y += 2;
          controller.goToSafePoint(point);
          onClose();
        }}>Safe point</Button>
        <Button onClick={() => {
          onClose();
          gameController.ZoneController.pickRaycastForLoc((point, surface) => {
            if (point) {
              controller.focusTerrain(point, surface?.getNormal(true, false));
            }
          }, 'go to');
        }}>Pick terrain</Button>
        <Button onClick={() => {
          gameController.ZoneController.showOverview();
          onClose();
        }}>Zone overview</Button>
      </Stack>
    </CommonDialog>
  );
}
