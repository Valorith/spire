# Editing a zone in Sage

Open **Scene tools** in the toolbar in Edit or Play. To try a layout without saving, select a spawn, press **T**, drag an axis, then cancel. In Play, opening an editor pauses movement.

## Select and place

| Action | Control |
| --- | --- |
| Find an entity | **Ctrl+K** |
| Select a group | **Shift+click** each model or **Shift+drag** a rectangle. **Select in scene** also works without Shift. |
| Transform the selection | Drag the center or an axis. Use **1** for move, **2** for rotate and **3** for scale where supported. |
| Adjust the pose | Wheel to turn, **Ctrl+wheel** to resize. Hold **Alt** for fine steps or **Shift** for snapping. |
| Frame the selection | **F** while transforming |
| Arrange a group | Use the transform bar to align, space, match facing or set on ground. |
| Duplicate a selection | **Ctrl+D** in the transform bar, then **Place copy** |
| Reuse a model | **Sample from scene**, then click the model. In **Add**, pin cards with the star. **1–9** select cards in **Favorites** or **Recent**. |
| Undo or redo | **Ctrl+Z**, **Ctrl+Y** or **Ctrl+Shift+Z**. While editing a draft, use its own history. |

A selection can contain up to 64 placements. **Scene layers** helps separate stacked floors and show traps, zone points and item areas. Isolation hides other placements until you end it. Hiding a door leaves its Play collision in place. Use **Bookmarks** to return to a view or revisit a safe landing in Play.

## Build an encounter

1. Drag an NPC onto the ground to place it. Drop one onto an existing NPC to edit the spawn group and its weights. Moving a spawn changes its placement. Changing size or appearance affects every use of that NPC type.
2. Use **Patrol → Draw route** to click terrain, drag numbered waypoints or insert a point with **+**. Set pauses and facing, then use **Preview** before saving. Check for other spawns using the same grid. Use the handles on a range or roam boundary to change its extent.
3. Drop an item onto the NPC for loot, equipment, supported appearance previews or merchant stock. Dropping it on a door opens the key picker with that item selected.
4. Select the finished placements and choose **Save as template**. Drag a template from **Scene tools → Templates** onto terrain and review the preview. Include both ends of any door trigger link.

Templates store the relative positions, headings and source references for the current zone and version in this browser. They need the original records. Copies reuse NPC types, create separate spawn groups by default and leave patrol paths with the originals. **Share original spawn groups** keeps the copied spawns tied to the same group. Templates, bookmarks and favorites are browser-local.

## Doors and destinations

Right-click a door to change its key or open **Door behavior**. Preview supported hinged doors, set the close timer or use **Link in scene** to pick another door. For a portal or zone point, choose a destination and **Pick on map**. Click the landing, adjust facing and choose **Use landing** before saving. A return link edits an existing destination door.

## Check and test

- **Scene checks** lists problems in loaded records and models. **Check terrain** also estimates floor clearance and flags possible patrol obstructions. Click a result to frame it, then use the pencil to edit. Review overlaps and terrain warnings individually. They can be intentional.
- In Edit, **Spawn preview** filters and rerolls spawns by hour, expansion, conditions and content flags. Stop to restore the previous models.
- In Play, **Play tests** previews nearby paths, roaming, aggro and assist lines, test keys, locks and traps. Restart clears the test key ring and trap state. Stop to restore the scene. Running the simulation writes no game data. Saving through the normal editing tools still changes records.
- The preview estimates proximity and sight. It limits motion to 40 nearby actors and range checks to 96. Server faction rules, scripts, combat and pathfinding can change the outcome. Portal tests report the destination without zoning.

**Edit history** keeps up to 40 supported saved field changes for the current zone session. Creates, copies, deletes, route changes and group membership changes are outside that history. If a save conflicts or its result is uncertain, reload and check the affected records before repeating it.
