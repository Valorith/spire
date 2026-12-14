import React from 'react';
import { Box, IconButton, Stack, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { DoorsDrawer } from './drawers/doors';
import { GroundSpawnsDrawer } from './drawers/ground-spawns';
import { LocationsDrawer } from './drawers/locations';
import { useOverlayContext } from './provider';
import superFancyBg from '../images/super_fancy_bg.png';

import './drawer.scss';

export const Drawer = () => {
  const { dialogState, closeDialogs } = useOverlayContext();
  if (!dialogState.doors && !dialogState.items && !dialogState.locations) {
    return null;
  }
  const title = dialogState.doors ? 'Doors' : dialogState.items ? 'Ground Items' : 'Locations';

  return (
    <Box
      key={(dialogState.doors || dialogState.items || dialogState.locations).requestId}
      className="drawer-bg drawer-bg-open"
      component="aside"
      aria-label={title}
      sx={{
        width             : 'min(350px, calc(100vw - 86px))',
        boxSizing         : 'border-box',
        overflow          : 'hidden',
        display           : 'flex',
        flexDirection     : 'column',
        top               : 0,
        bottom            : 0,
        p                 : 1.5,
        backgroundColor: 'rgba(20, 24, 31, 0.94)',
        backgroundImage: `url(${superFancyBg})`,
        backgroundRepeat: 'repeat',
        backgroundPosition: 'center',
      }}
    >
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
        <Typography variant="h6">{title}</Typography>
        <IconButton size="small" aria-label={`Close ${title}`} onClick={closeDialogs}>
          <CloseIcon />
        </IconButton>
      </Stack>
      <Box sx={{ overflowY: 'auto', overflowX: 'hidden', px: 1, py: 1, flex: 1 }}>
        {dialogState.doors ? <DoorsDrawer initialId={dialogState.doors.id} initialPoint={dialogState.doors.point} />
          : dialogState.items ? <GroundSpawnsDrawer initialPoint={dialogState.items.point} initialId={dialogState.items.id} />
            : <LocationsDrawer initial={dialogState.locations} />}
      </Box>
    </Box>
  );
};

export default Drawer;
