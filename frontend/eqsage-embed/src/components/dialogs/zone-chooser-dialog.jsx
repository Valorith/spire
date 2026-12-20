import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  FormControl,
  IconButton,
  InputLabel,
  ListItemText,
  MenuItem,
  OutlinedInput,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';

import InfoIcon from '@mui/icons-material/Info';
import LinkOffIcon from '@mui/icons-material/LinkOff';

import { useMainContext } from '../main/context';
import * as keyval from 'idb-keyval';
import { useConfirm } from 'material-ui-confirm';
import { VERSION, expansions } from 'sage-core/model/constants';
import {
  deleteEqFolder,
  getEQFile,
  writeEQFile,
} from 'sage-core/util/fileHandler';
import { AboutDialog } from './about-dialog';
import { Delayed } from '../spire/sage-loading';
import { assetUrl } from '../../embed-config';
const sameZone = (a, b) => a.short_name === b.short_name &&
  Number(a.version ?? 0) === Number(b.version ?? 0);

const ITEM_HEIGHT = 48;
const ITEM_PADDING_TOP = 8;
const POPUP_Z_INDEX = 2600;
const MenuProps = {
  sx: {
    zIndex: POPUP_Z_INDEX,
  },
  slotProps: {
    root: {
      sx: {
        zIndex: POPUP_Z_INDEX,
      },
    },
  },
  PaperProps: {
    style: {
      maxHeight: ITEM_HEIGHT * 4.5 + ITEM_PADDING_TOP,
      zIndex   : POPUP_Z_INDEX,
      width    : 250,
    },
  },
};
export const ZoneChooserDialog = ({ open }) => {
  const [_type, _setType] = useState('unknown');
  const {
    selectedZone,
    setSelectedZone,
    setZoneDialogOpen,
    setModelExporter,
    loadGameController,
    Spire,
    setZones,
    recentList,
    setRecentList,
    rootFileSystemHandle,
  } = useMainContext();
  const [zoneList, setZoneList] = useState([]);
  const [expansionFilter, setExpansionFilter] = useState([]);
  const [choice, setChoice] = useState(null);
  const zone = choice?.zone;
  const [query, setQuery] = useState('');
  const [requestedName, setRequestedName] = useState('');
  const [loadingZones, setLoadingZones] = useState(true);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [enteringZone, setEnteringZone] = useState(false);
  const [enteringModelReview, setEnteringModelReview] = useState(false);

  const autocompleteRef = useRef(null);
  const previewAutoEnterRef = useRef(false);
  const filteredZoneList = useMemo(() => {
    if (expansionFilter.length === 0) {
      return zoneList;
    }
    return zoneList.filter((z) => {
      return expansionFilter.includes(z.expansion);
    });
  }, [zoneList, expansionFilter]);
  const zoneOptions = useMemo(
    () =>
      filteredZoneList.map((z, idx) => ({
        label: `${z.long_name} - ${z.short_name} ${
          z.version > 0 ? `[v${z.version}]` : ''
        }`.trim(),
        id  : idx,
        key : `${z.id}-${z.zoneidnumber}`,
        zone: z,
      })),
    [filteredZoneList]
  );

  const handleExpansionFilterChange = (event) => {
    const {
      target: { value },
    } = event;
    const filter = typeof value === 'string' ? value.split(',').map(Number) : value;
    setExpansionFilter(filter);
    setRequestedName('');
    if (zone && filter.length && !filter.includes(zone.expansion)) {
      setChoice(null);
      setQuery('');
    }
  };

  useEffect(() => {
    // Spire refreshes zone and character assets individually on use. Merely
    // browsing the list must never purge an older or unversioned cache.
    if (!rootFileSystemHandle || Spire) {
      return;
    }
    (async () => {
      const assetData = await getEQFile('data', 'version.json', 'json');
      if (assetData?.version === VERSION) {
        return;
      }
      console.log('Purging assets');
      await deleteEqFolder('data');
      await deleteEqFolder('items');
      await deleteEqFolder('models');
      await deleteEqFolder('objects');
      await deleteEqFolder('zones');
      await deleteEqFolder('textures');
      await writeEQFile(
        'data',
        'version.json',
        JSON.stringify({ version: VERSION })
      );
    })();
  }, [rootFileSystemHandle, Spire]);

  const selectAndExit = useCallback(
    async (zone, save = true) => {
      if (!zone?.short_name) {
        return;
      }
      setEnteringZone(true);
      try {
        if (save) {
          setRecentList((prev) => [zone, ...prev.filter((item) => !sameZone(item, zone))].slice(0, 10));
        }
        setSelectedZone(zone);
        setZoneDialogOpen(false);
        void loadGameController().catch((error) => {
          console.error('[ZoneChooserDialog] failed to start zone editor controller load', error);
        });
      } finally {
        setEnteringZone(false);
      }
    },
    [loadGameController, setZoneDialogOpen, setSelectedZone, setRecentList]
  );

  // A fast Enter can beat the zones request. Opening a known zone as a
  // custom file would lose its database ID, spawns and editing context.
  useEffect(() => {
    if (!open || loadingZones || !requestedName) return;
    setRequestedName('');
    const existing = zoneList.find((row) =>
      row.short_name?.toLowerCase() === requestedName && Number(row.version ?? 0) === 0
    );
    if (existing) {
      void selectAndExit(existing);
    } else if (/^[a-z0-9_-]+$/i.test(requestedName)) {
      void selectAndExit({ short_name: requestedName, id: -1, long_name: requestedName }, false);
    }
  }, [open, loadingZones, requestedName, zoneList, selectAndExit]);

  useEffect(() => {
    const previewZoneName = window.__spireSagePreviewZone;
    if (
      !previewZoneName ||
      previewAutoEnterRef.current ||
      selectedZone ||
      enteringZone ||
      !zoneList.length
    ) {
      return;
    }

    const previewZone = zoneList.find((z) => z.short_name === previewZoneName);
    if (!previewZone) {
      return;
    }

    previewAutoEnterRef.current = true;
    void selectAndExit(previewZone);
  }, [enteringZone, selectedZone, selectAndExit, zoneList]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let current = true;
    setLoadingZones(true);
    setZoneList([]);
    setChoice(null);
    setQuery('');
    setRequestedName('');
    const focus = setTimeout(() => autocompleteRef.current?.querySelector('input')?.focus(), 0);
    const getZones = async () => {
      if (Spire && Spire.mayReadZoneData?.('zones') !== false) {
        try {
          const zones = await Spire.Zones.getZones();
          if (Array.isArray(zones)) {
            return zones;
          }
        } catch (error) {
          console.warn('Could not load zones from Spire', error);
        }
      }
      const response = await fetch(assetUrl('static/zoneData.json'));
      return response.json();
    };
    void getZones()
      .then((rows) => {
        if (current) {
          setZoneList(rows);
          // A briefly mounted chooser can close before the request finishes.
          // Keep the last loaded catalog available to the active editor.
          setZones(rows);
        }
      })
      .catch((error) => {
        if (current) setRequestedName('');
        console.warn('Could not load zones', error);
      })
      .finally(() => {
        if (current) {
          setLoadingZones(false);
        }
      });
    return () => {
      current = false;
      clearTimeout(focus);
    };
  }, [open, Spire, setZones]);

  const confirm = useConfirm();

  const openModelReview = async () => {
    setEnteringModelReview(true);
    const url = new URL(window.location.href);
    url.searchParams.set('sageModelReview', '1');
    window.history.replaceState(null, '', url.toString());
    setModelExporter(true);
    setZoneDialogOpen(false);
    try {
      await loadGameController();
    } catch (error) {
      console.error('[ZoneChooserDialog] failed to start model review', error);
      setModelExporter(false);
      setZoneDialogOpen(true);
    } finally {
      setEnteringModelReview(false);
    }
  };

  const unlinkDir = () => {
    confirm({
      confirmationText: 'Unlink',
      title           : 'Unlink EQ Directory',
    })
      .then(() => {
        if (window.electronAPI && window.electronFS) {
          if (window.electronAPI.unlinkEqDirectory) {
            window.electronAPI.unlinkEqDirectory();
          } else {
            localStorage.removeItem('eqdir');
          }
          window.location.reload();
        } else {
          keyval.del('eqdir').then(() => {
            window.location.reload();
          });
        }

      })
      .catch(() => {
        /* ... */
      });
  };

  return (
    <Box
      sx={{
        position      : 'fixed',
        inset         : 0,
        zIndex        : 2400,
        display       : open ? 'flex' : 'none',
        alignItems    : 'center',
        justifyContent: 'center',
        padding       : { xs: 1.5, sm: 3 },
        background    : 'rgba(4, 6, 10, 0.35)',
        pointerEvents : 'auto',
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <Box
        role="dialog"
        aria-modal="true"
        aria-labelledby="spire-zone-chooser-title"
        sx={{
          position      : 'relative',
          width         : '100%',
          maxWidth      : 520,
          minWidth      : 0,
          maxHeight     : '100%',
          overflowY     : 'auto',
          border        : '1px solid rgba(221, 208, 160, 0.7)',
          background    : 'linear-gradient(180deg, rgba(17, 24, 34, 0.98), rgba(9, 13, 19, 0.98))',
          boxShadow     : '0 18px 48px rgba(0, 0, 0, 0.55)',
          borderRadius  : '6px',
          color         : '#e8dcc0',
          pointerEvents : 'auto',
          padding       : 2,
        }}
      >
        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
          <IconButton
            aria-label="About / Contact"
            color="inherit"
            onClick={() => setAboutOpen(true)}
            title="About / Contact"
          >
            <InfoIcon />
          </IconButton>
          <Typography id="spire-zone-chooser-title" className="ui-dialog-title" align="center">
            EQ Sage: Zone Editor
          </Typography>
          <IconButton
            aria-label="Unlink EQ Directory"
            color="inherit"
            disabled={!!selectedZone}
            onClick={unlinkDir}
            title="Unlink EQ Directory"
          >
            <LinkOffIcon />
          </IconButton>
        </Stack>
        <AboutDialog open={aboutOpen} setOpen={setAboutOpen} />
        <Stack alignContent={'center'} alignItems={'center'} direction={'column'}>
          <FormControl
            size="small"
            sx={{ width: '100%', maxWidth: 300, margin: '5px auto' }}
          >
            <InputLabel id="zone-filter-label">Expansion Filter</InputLabel>
            <Select
              labelId="zone-filter-label"
              id="zone-filter"
              name="expansionFilter"
              fullWidth={false}
              multiple
              value={expansionFilter}
              onChange={handleExpansionFilterChange}
              inputProps={{ 'aria-label': 'Expansion Filter' }}
              input={
                <OutlinedInput
                  label="Expansion Filter"
                  inputProps={{
                    'aria-label': 'Expansion Filter',
                    name        : 'expansionFilter',
                  }}
                />
              }
              renderValue={(selected) =>
                selected.length === 0
                  ? 'None'
                  : selected.map((a) => expansions[a]).join(', ')
              }
              MenuProps={MenuProps}
            >
              {expansions.map((name, idx) => (
                <MenuItem key={name} value={idx}>
                  <Checkbox checked={expansionFilter.includes(idx)} />
                  <ListItemText primary={name} />
                </MenuItem>
              ))}
            </Select>

            <Autocomplete
              ref={autocompleteRef}
              size="small"
              freeSolo
              sx={{ margin: '15px 0' }}
              slotProps={{
                popper: {
                  sx: {
                    zIndex: POPUP_Z_INDEX,
                  },
                },
              }}
              id="zone-chooser"
              loading={loadingZones}
              value={choice}
              inputValue={query}
              onBlur={() => setRequestedName('')}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setRequestedName('');
              }}
              onInputChange={(_event, value, reason) => {
                setQuery(value);
                if (reason === 'input' || reason === 'clear') {
                  setChoice(null);
                  setRequestedName('');
                }
              }}
              isOptionEqualToValue={(option, value) => option.key === value.key}
              noOptionsText={'Enter Custom File and Press Return'}
              onChange={(event, value) => {
                if (typeof value === 'string') {
                  setRequestedName(value.trim().toLowerCase());
                  return;
                }
                setRequestedName('');
                setChoice(value);
                if (value && event.key === 'Enter') void selectAndExit(value.zone);
              }}
              renderOption={(props, option) => {
                const { key: _key, ...attributes } = props;
                return (
                  <li {...attributes} key={option.key}>
                    {option.label}
                  </li>
                );
              }}
              options={zoneOptions}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label="Zone"
                  InputProps={{
                    ...params.InputProps,
                    endAdornment: <>
                      {loadingZones && <Delayed>
                        <span className="sage-wait" role="progressbar" aria-label="Loading zones" />
                      </Delayed>}
                      {params.InputProps.endAdornment}
                    </>,
                  }}
                  inputProps={{
                    ...params.inputProps,
                    'aria-label': 'Zone',
                    'aria-busy' : loadingZones,
                    name        : 'zone',
                  }}
                />
              )}
            />
          </FormControl>
          <FormControl sx={{ maxWidth: 'min(400px, 100%)' }}>
            <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
              {recentList.map((zone) => (
                <Chip
                  key={`chip-${zone.short_name}-${zone.version ?? 0}`}
                  disabled={loadingZones}
                  label={`${zone.long_name} ${
                    zone.version > 0 ? `[v${zone.version}]` : ''
                  }`.trim()}
                  variant="outlined"
                  onClick={async () => {
                    const current = zoneList.find((row) => sameZone(row, zone));
                    if (current) {
                      return selectAndExit(current);
                    }
                    try {
                      await confirm({
                        title           : `Remove unavailable zone ${zone.short_name} from recents?`,
                        confirmationText: 'Remove',
                      });
                      setRecentList((list) => list.filter((item) => !sameZone(item, zone)));
                    } catch {
                      // Cancel keeps the shortcut for another server.
                    }
                  }}
                  onDelete={() => setRecentList((list) => list.filter((item) => !sameZone(item, zone)))}
                />
              ))}
            </Stack>
          </FormControl>
        </Stack>
        <Stack direction={'column'}>
          <Button
            color="primary"
            onClick={() => {
              void selectAndExit(zone);
            }}
            disabled={!zone || enteringZone}
            variant="outlined"
            sx={{ margin: '5px auto' }}
          >
            {enteringZone ? 'Preparing Zone Editor...' : 'Enter Zone Editor'}
          </Button>
          <Button
            color="primary"
            onClick={() => void openModelReview()}
            disabled={enteringZone || enteringModelReview}
            variant="text"
            sx={{ margin: '2px auto 0', fontSize: '13px' }}
          >
            {enteringModelReview ? 'Preparing Model Review…' : 'Open Model Review'}
          </Button>
        </Stack>
      </Box>
    </Box>

  );
};
