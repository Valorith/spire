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
  Divider,
  FormControl,
  IconButton,
  Stack,
  Checkbox,
  FormControlLabel,
  TextField,
  Typography,
  Slider,
} from '@mui/material';

import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import BABYLON from '@bjs';
import { gameController } from '../../../viewer/controllers/GameController';
import { useMainContext } from '@/components/main/context';
import { useZoneContext } from '@/components/zone/zone-context';
import { useAlertContext } from '@/context/alerts';
import {
  applyDoorPlacement,
  collectDoorLifecycleStats,
  getRenderableDoors,
  loadDoorModelCatalog,
  loadDoorsForZone,
  degreesToEqHeading,
  stripDoorEditorFields,
  toDoorPlacement,
  toDoorPayload,
} from '../door-loader';

const { Tools } = BABYLON;
function getRandomNumber(min, max) {
  return Math.random() * (max - min) + min;
}

const getDoorController = () =>
  window.gameController?.ZoneController ?? gameController.ZoneController;

// The scene outlives the drawer. Keep writes ordered across drawer remounts
// and only let the newest edit for each mesh change its live transform.
const savesByDoorNode = new WeakMap();
const latestSaveByMesh = new WeakMap();
const waitForDoorSaves = (node) =>
  (savesByDoorNode.get(node) ?? Promise.resolve()).catch(() => undefined);

const DoorField = ({ mesh, field, label, disabled, onSave, ...props }) => {
  const [draft, setDraft] = useState(null);
  const current = mesh?.dataReference?.[field] ??
    (field === 'incline' && mesh ? 0 : '');
  return (
    <TextField
      {...props}
      label={field === 'size' ? 'Size (%)' : label}
      disabled={disabled || !mesh?.dataReference}
      size="small"
      type="number"
      inputProps={{
        'aria-label': `Door ${label}`,
        step: field === 'size' || field === 'incline' ? 1 : 'any',
        min: field === 'size' ? 1 : undefined,
        style: { textAlign: 'center' },
      }}
      value={draft ?? current ?? ''}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => {
        setDraft(null);
        const value = event.target.valueAsNumber;
        if (!Number.isFinite(value) || value === current || !mesh || mesh.isDisposed()) return;
        onSave(field, value);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.target.blur();
        if (event.key === 'Escape') setDraft(null);
      }}
    />
  );
};

export const DoorsDrawer = ({ selectedObject }) => {
  const { openAlert } = useAlertContext();
  const { selectedZone, Spire } = useMainContext();
  const { setDoors } = useZoneContext();
  const [selectedModel, setSelectedModel] = useState('');
  const [doRandom, setDoRandom] = useState(false);
  const [rotateClamp, setRotateClamp] = useState([0, 360]);
  const [scaleClamp, setScaleClamp] = useState([1, 3]);
  const [importOpen, setImportOpen] = useState(false);
  const [, forceRender] = useState({});
  const [objectMap, setObjectMap] = useState({});
  const [availableModels, setAvailableModels] = useState([]);
  const [availableModelsLoaded, setAvailableModelsLoaded] = useState(false);
  const [selectedMesh, setSelectedMesh] = useState(selectedObject);
  const [mutationPending, setMutationPending] = useState(false);
  const editing = useRef(false);
  const doorsRef = useRef([]);
  const missingModelsRef = useRef([]);
  const canTransformDoors = typeof getDoorController()?.editMesh === 'function';
  const availableModelSet = useMemo(
    () => new Set(availableModels.map((model) => model.toLowerCase())),
    [availableModels]
  );

  useEffect(() => {
    const controller = getDoorController();
    return () => {
      if (editing.current) controller?.activeMeshEditCleanup?.(false);
      editing.current = false;
    };
  }, [selectedZone?.short_name, selectedZone?.version]);

  const createDoorApi = useCallback(() => {
    if (!Spire) {
      return null;
    }
    return new Spire.SpireApiTypes.DoorApi(...Spire.SpireApi.cfg());
  }, [Spire]);

  const refreshDoorStats = useCallback((doors = doorsRef.current) => {
    const controller = getDoorController();
    const renderableDoors = getRenderableDoors(doors);
    return collectDoorLifecycleStats({
      controller,
      result: {
        doors,
        loadedMeshes  : controller?.doorNode?.getChildren?.().filter(
          (node) => node?.dataReference
        ).length ?? 0,
        missingModels : missingModelsRef.current,
        renderableDoors,
      },
      zoneKey: `${selectedZone?.short_name ?? ''}:${selectedZone?.version ?? 0}`,
    });
  }, [selectedZone?.short_name, selectedZone?.version]);

  const loadDoors = useCallback(async (forceReload = false) => {
    if (!Spire || !selectedZone?.short_name) {
      doorsRef.current = [];
      missingModelsRef.current = [];
      setDoors([]);
      return {
        doors          : [],
        invisibleDoors : [],
        loadedMeshes   : 0,
        missingModels  : [],
        renderableDoors: [],
      };
    }

    const result = await loadDoorsForZone({
      Spire,
      selectedZone,
      availableModelSet: availableModelsLoaded ? availableModelSet : null,
      forceReload,
    });
    if (result.cancelled) return result;
    const doors = result.doors ?? [];
    doorsRef.current = doors;
    missingModelsRef.current = result.missingModels ?? [];
    setDoors([...doors]);

    return result;
  }, [
    Spire,
    selectedZone,
    availableModelSet,
    availableModelsLoaded,
    setDoors,
  ]);

  const persistDoor = useCallback(
    (mesh = selectedMesh) => {
      const doorNode = getDoorController()?.doorNode;
      if (!mesh?.dataReference?.id || !selectedZone || !doorNode ||
          mesh.isDisposed() || mesh.parent !== doorNode) {
        return Promise.resolve(null);
      }

      const payload = stripDoorEditorFields(
        toDoorPayload(mesh.dataReference, selectedZone, mesh)
      );
      latestSaveByMesh.set(mesh, payload);
      const queued = waitForDoorSaves(doorNode)
        .then(async () => {
          const doorsApi = createDoorApi();
          let response;
          try {
            response = await doorsApi.updateDoor({ id: payload.id, door: payload });
          } catch (error) {
            const saved = doorsRef.current.find((door) => door.id === payload.id);
            if (saved && latestSaveByMesh.get(mesh) === payload && !mesh.isDisposed() &&
                mesh.parent === getDoorController()?.doorNode) {
              applyDoorPlacement(mesh, saved);
              setDoors([...doorsRef.current]);
              forceRender({});
            }
            throw error;
          }
          const data = Array.isArray(response?.data) ? response.data[0] : response?.data;
          const updatedDoor = { ...payload, ...data };
          if (mesh.isDisposed() || mesh.parent !== getDoorController()?.doorNode) {
            return updatedDoor;
          }
          if (latestSaveByMesh.get(mesh) === payload) {
            applyDoorPlacement(mesh, updatedDoor);
            forceRender({});
          }
          // Keep the loader's shared result current when the drawer reopens.
          const saved = doorsRef.current.find((door) => door.id === payload.id);
          if (saved) Object.assign(saved, updatedDoor);
          setDoors([...doorsRef.current]);
          if (latestSaveByMesh.get(mesh) === payload) {
            refreshDoorStats(doorsRef.current);
          }
          return updatedDoor;
        });
      savesByDoorNode.set(doorNode, queued);
      return queued;
    },
    [
      createDoorApi,
      refreshDoorStats,
      selectedMesh,
      selectedZone,
      setDoors,
    ]
  );

  const editMesh = useCallback(async () => {
    const controller = getDoorController();
    if (typeof controller?.editMesh !== 'function' || !selectedMesh ||
        mutationPending || editing.current || selectedMesh.isDisposed()) {
      return;
    }
    editing.current = true;
    setMutationPending(true);
    // Clicking Move blurs a numeric field first. Finish that save (or its
    // rollback) before the gizmo captures the transform for Escape.
    await waitForDoorSaves(controller.doorNode);
    if (!editing.current || !controller.scene || !controller.canvas ||
        selectedMesh.isDisposed() || selectedMesh.parent !== controller.doorNode) {
      editing.current = false;
      setMutationPending(false);
      return;
    }
    controller.editMesh(selectedMesh, (commit) => {
      editing.current = false;
      if (!commit) {
        setMutationPending(false);
        return;
      }
      persistDoor(selectedMesh)
        .then(() => openAlert(`Updated ${selectedMesh.name}`))
        .catch((e) => {
          console.warn('Error updating door', e);
          openAlert(`Error updating ${selectedMesh.name}`, 'warning');
        })
        .finally(() => setMutationPending(false));
    });
  }, [selectedMesh, persistDoor, openAlert, mutationPending]);

  const deleteMesh = useCallback(async () => {
    const mesh = selectedMesh;
    if (!mesh || mutationPending || editing.current || mesh.isDisposed()) {
      return;
    }

    const deleteLocal = () => {
      const id = Number(mesh.dataReference?.id);
      mesh.dispose();
      if (Number.isFinite(id)) {
        doorsRef.current = doorsRef.current.filter(
          (door) => Number(door.id) !== id
        );
        setDoors(doorsRef.current);
      }
      setSelectedMesh(null);
      refreshDoorStats(doorsRef.current);
    };

    if (!mesh.dataReference?.id || !Spire) {
      deleteLocal();
      return;
    }

    setMutationPending(true);
    try {
      await waitForDoorSaves(mesh.parent);
      await createDoorApi().deleteDoor({ id: mesh.dataReference.id });
      await loadDoors(true);
      setSelectedMesh(null);
      openAlert(`Deleted ${mesh.name}`);
    } catch (e) {
      console.warn('Error deleting door', e);
      openAlert(`Error deleting ${mesh.name}`, 'warning');
    } finally {
      setMutationPending(false);
    }
  }, [
    Spire,
    createDoorApi,
    loadDoors,
    mutationPending,
    openAlert,
    refreshDoorStats,
    selectedMesh,
    setDoors,
  ]);

  useEffect(() => {
    const clickCallback = (mesh) => {
      if (editing.current) {
        return;
      }
      const controller = getDoorController();
      const objectContainer = controller?.doorNode ?? controller?.objectContainer;
      if (objectContainer && mesh?.parent === objectContainer) {
        setSelectedMesh(mesh);
      }
    };

    const controller = getDoorController();
    controller?.addClickCallback?.(clickCallback);
    const keydown = (e) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        e.target?.isContentEditable
      ) {
        return;
      }
      if (e.key.toLowerCase() === 'r') {
        editMesh();
      }
      if (e.key === 'Delete') {
        deleteMesh();
      }
    };

    document.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('keydown', keydown);
      controller?.removeClickCallback?.(clickCallback);
      controller?.unassignGlow?.(selectedMesh);
    };
  }, [editMesh, selectedMesh, deleteMesh]);

  useEffect(() => {
    if (!Spire || !selectedZone?.short_name) {
      return;
    }
    let current = true;
    (async () => {
      try {
        const result = await loadDoors();
        if (!current || result.cancelled) {
          return;
        }
        doorsRef.current = result.doors ?? [];
      } catch (e) {
        console.warn('Error loading doors', e);
        openAlert('Error updating zone', 'warning');
      }
    })();

    return () => {
      current = false;
    };
  }, [Spire, selectedZone?.short_name, selectedZone?.version, openAlert, loadDoors]);

  useEffect(() => {
    const controller = getDoorController();
    controller?.assignGlow?.(selectedMesh);

    return () => controller?.unassignGlow?.(selectedMesh);
  }, [selectedMesh]);

  useEffect(() => {
    let current = true;
    loadDoorModelCatalog()
      .then(({ objectMap, availableModels }) => {
        if (!current) {
          return;
        }
        setObjectMap(objectMap || {});
        setAvailableModels(availableModels);
        setAvailableModelsLoaded(true);
      })
      .catch((error) => {
        console.warn('Error loading door model catalog', error);
        if (current) {
          setAvailableModelsLoaded(true);
          openAlert('Error loading door model catalog', 'warning');
        }
      });
    return () => {
      current = false;
    };
  }, [openAlert]);

  const stamp = useCallback(() => {
    if (!selectedModel || mutationPending) {
      return;
    }
    const commitDoor = async (loc, mesh = null) => {
      if (!loc) {
        return;
      }
      const { x, y, z } = loc;
      const rotationY = doRandom
        ? getRandomNumber(rotateClamp[0], rotateClamp[1])
        : Tools.ToDegrees(mesh?.rotation?.y ?? 0);
      const scale = doRandom
        ? getRandomNumber(scaleClamp[0], scaleClamp[1])
        : mesh?.scaling?.y ?? 1;
      const nextDoorId =
        Math.max(0, ...doorsRef.current.map((door) => door.doorid ?? 0)) + 1;
      const draftDoor = toDoorPlacement({
        buffer                : 0,
        client_version_mask   : 0xffffffff,
        close_timer_ms        : 0,
        content_flags         : null,
        content_flags_disabled: null,
        dest_heading          : 0,
        dest_instance         : 0,
        dest_x                : 0,
        dest_y                : 0,
        dest_z                : 0,
        dest_zone             : null,
        disable_timer         : 0,
        door_param            : 0,
        doorid                : nextDoorId,
        doorisopen            : 0,
        dz_switch_id          : 0,
        guild                 : 0,
        heading               : degreesToEqHeading(rotationY),
        incline               : 0,
        invert_state          : 0,
        is_ldon_door          : 0,
        keyitem               : 0,
        lockpick              : 0,
        max_expansion         : -1,
        min_expansion         : -1,
        name                  : selectedModel,
        nokeyring             : 0,
        opentype              : 0,
        pos_x                 : z,
        pos_y                 : x,
        pos_z                 : y,
        size                  : Math.max(1, Math.round(scale * 100)),
        triggerdoor           : 0,
        triggertype           : 0,
        version               : selectedZone?.version ?? 0,
        zone                  : selectedZone?.short_name,
      });

      const payload = stripDoorEditorFields(
        toDoorPayload(draftDoor, selectedZone)
      );

      setMutationPending(true);
      try {
        await waitForDoorSaves(controller.doorNode);
        const response = await createDoorApi().createDoor({ door: payload });
        const createdDoor = Array.isArray(response?.data)
          ? response.data[0]
          : response?.data;
        await loadDoors(true);
        const createdMesh = getDoorController()?.doorNode?.getChildren?.().find(
          (candidate) =>
            Number(candidate?.dataReference?.id) === Number(createdDoor?.id)
        );
        setSelectedMesh(createdMesh ?? null);
        openAlert(`Created ${createdDoor?.name ?? selectedModel}`);
      } catch (e) {
        console.warn('Error creating door', e);
        openAlert(`Error creating ${selectedModel}`, 'warning');
      } finally {
        setMutationPending(false);
      }
    };

    const controller = getDoorController();
    if (typeof controller?.pickRaycastForLoc !== 'function') {
      return;
    }
    controller.pickRaycastForLoc(commitDoor);
  }, [
    createDoorApi,
    doRandom,
    loadDoors,
    mutationPending,
    openAlert,
    rotateClamp,
    scaleClamp,
    selectedModel,
    selectedZone,
  ]);

  const modelOptions = useMemo(
    () =>
      availableModels.map((model, idx) => ({
        id   : idx,
        key  : model,
        label: objectMap[model.toUpperCase()]
          ? `[${objectMap[model.toUpperCase()]}] ${model}`
          : model,
        model,
      })),
    [availableModels, objectMap]
  );
  const optionIdx = modelOptions.findIndex((option) => option.model === selectedModel);

  const saveFieldEdit = useCallback((field, value) => {
    if (editing.current || mutationPending) return;
    const door = { ...selectedMesh.dataReference, [field]: value };
    if (field === 'size') door.size = Math.max(1, Math.min(65535, Math.round(value)));
    if (field === 'incline') door.incline = Math.round(value);
    applyDoorPlacement(selectedMesh, door);
    forceRender({});
    persistDoor().catch((e) => {
      console.warn('Error saving door edits', e);
      openAlert('Error saving door edits', 'warning');
    });
  }, [persistDoor, openAlert, selectedMesh, mutationPending]);

  return (
    <Stack direction="column" sx={{ height: '90%' }}>
      <Divider sx={{ margin: '5px' }} />
      <Box sx={{ padding: '10px' }}>
        <Stack direction="column" sx={{ marginBottom: '5px' }}>
          <Typography
            sx={{
              fontSize   : '17px',
              marginTop  : '5px',
              paddingLeft: '5px',
            }}
          >
            Selected Door [{selectedMesh?.name ?? 'None'}]
          </Typography>
          <>
            <Button
              fullWidth
              variant={'outlined'}
              sx={{ margin: '5px auto' }}
              disabled={!selectedMesh || !canTransformDoors || mutationPending}
              onClick={editMesh}
            >
              <Typography
                variant="h6"
                sx={{
                  textAlign : 'center',
                  userSelect: 'none',
                  fontSize  : '17px',
                  color     : selectedMesh ? 'text.primary' : 'text.secondary',
                }}
              >
                Move/Rotate/Scale [R]
              </Typography>
            </Button>
            <Button
              fullWidth
              variant={'outlined'}
              sx={{ margin: '5px auto' }}
              disabled={!selectedMesh || mutationPending}
              onClick={deleteMesh}
            >
              <Typography
                variant="h6"
                sx={{
                  textAlign : 'center',
                  userSelect: 'none',
                  fontSize  : '17px',
                  color     : selectedMesh ? 'text.primary' : 'text.secondary',
                }}
              >
                Remove Door [Delete]
              </Typography>
            </Button>
            <Stack direction="row" mt={2} gap={1} key={selectedMesh?.uniqueId}>
              {['x', 'y', 'z'].map((axis) => (
                <DoorField
                  key={axis}
                  field={`pos_${axis}`}
                  label={axis.toUpperCase()}
                  mesh={selectedMesh}
                  disabled={mutationPending}
                  onSave={saveFieldEdit}
                />
              ))}
            </Stack>
            <Stack direction="row" sx={{ marginTop: '8px', gap: '8px' }}>
              {['heading', 'incline', 'size'].map((field) => (
                <DoorField
                  key={`${selectedMesh?.uniqueId}-${field}`}
                  fullWidth
                  field={field}
                  label={field[0].toUpperCase() + field.slice(1)}
                  mesh={selectedMesh}
                  disabled={mutationPending}
                  onSave={saveFieldEdit}
                />
              ))}
            </Stack>
          </>
        </Stack>
      </Box>
      <Divider sx={{ margin: '5px' }} />

      <Box sx={{ padding: '10px' }}>
        <Stack direction="row" sx={{ marginBottom: '5px' }}>
          <Typography
            sx={{
              fontSize   : '17px',
              marginTop  : '15px',
              paddingLeft: '5px',
            }}
          >
            Placable Doors
          </Typography>
          <Stack
            direction="row"
            sx={{ position: 'absolute', right: '20px', marginTop: '7px' }}
          >
            <IconButton
              disabled={optionIdx < 1}
              onClick={() => {
                if (optionIdx >= 1) {
                  setSelectedModel(modelOptions[optionIdx - 1].model);
                }
              }}
            >
              <ArrowBackIcon />
            </IconButton>
            <IconButton
              disabled={optionIdx === -1 || optionIdx >= modelOptions.length - 1}
              onClick={() => {
                if (optionIdx >= 0 && optionIdx < modelOptions.length - 1) {
                  setSelectedModel(modelOptions[optionIdx + 1].model);
                }
              }}
            >
              <ArrowForwardIcon />
            </IconButton>
          </Stack>
        </Stack>

        <FormControl fullWidth>
          <Autocomplete
            value={
              modelOptions.find((option) => option.model === selectedModel) ?? null
            }
            size="small"
            sx={{ margin: '5px 0' }}
            slotProps={{
              popper: {
                sx: { zIndex: 200100 },
              },
            }}
            isOptionEqualToValue={(option, value) => option.key === value?.key}
            onChange={async (e, values) => {
              setSelectedModel(values?.model ?? '');
            }}
            renderOption={(props, option) => {
              return (
                <li {...props} key={option.key}>
                  {option.label}
                </li>
              );
            }}
            options={modelOptions}
            renderInput={(params) => (
              <TextField
                onKeyDown={(e) => e.stopPropagation()}
                {...params}
                label="Select Door"
              />
            )}
          />
        </FormControl>
        <Button
          fullWidth
          variant={'outlined'}
          sx={{ margin: '5px auto' }}
          disabled={!selectedModel || mutationPending}
          onClick={stamp}
        >
          <Typography
            variant="h6"
            sx={{
              textAlign : 'center',
              userSelect: 'none',
              fontSize  : '17px',
              color     : selectedModel ? 'text.primary' : 'text.secondary',
            }}
          >
            Add Door [{selectedModel || 'None'}]
          </Typography>
        </Button>

        <Divider sx={{ margin: '5px' }} />
      </Box>
    </Stack>
  );
};
