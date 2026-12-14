import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack } from '@mui/material';
import GitHubIcon from '@mui/icons-material/GitHub';
import MapIcon from '@mui/icons-material/Map';

export const AboutDialog = ({ open, setOpen }) => {
  const close = () => setOpen(false);
  return (
    <Dialog
      maxWidth="xs"
      open={open}
      onClose={close}
      aria-labelledby="spire-zone-about-title"
    >
      <DialogTitle id="spire-zone-about-title" align="center">
        About the Spire Zone Editor
      </DialogTitle>
      <DialogContent>
        <Stack alignItems="center">
          <Button
            href="https://github.com/Valorith/spire"
            target="_blank"
            rel="noopener noreferrer"
            startIcon={<GitHubIcon />}
          >
            Spire GitHub
          </Button>
          <Button
            href="https://eqmap.vercel.app"
            target="_blank"
            rel="noopener noreferrer"
            startIcon={<MapIcon />}
          >
            EQ Advanced Maps
          </Button>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ justifyContent: 'center' }}>
        <Button color="inherit" autoFocus onClick={close}>
          Done
        </Button>
      </DialogActions>
    </Dialog>
  );
};
