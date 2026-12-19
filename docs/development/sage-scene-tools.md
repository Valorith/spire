# Editing a zone in Sage

Open **Scene tools** in the toolbar in Edit or Play. To try a layout without saving, select a spawn, press **T**, drag an axis, then cancel. In Play, you can walk while browsing, placing and transforming content. If an inspector frames a distant record, focus the scene and move to return to your player.

The gold tab marks the current mode. Choose **Play** to enter the zone or **Edit** to return to the editor camera. In Play, click the runner to adjust speed. **Esc** dismisses the active tool first. Open **SAGE → Spawns** or an NPC’s **Spawn settings → Spawn editor** for the full encounter controls. Switching zones ends Play.

## Watch a running zone

**Live** shows the positions and headings of players, NPCs, pets and corpses with race models from your EverQuest installation. Cyan rings mark players, gold rings mark NPCs, purple rings mark pets and coral rings mark corpses. Nearby NPCs use Edit’s nameplates and level badges with their current name and level.

Choose the base zone or a running instance. Click a model, marker or nameplate to open its panel. **Follow** tracks the selected entity. **Free camera** stops tracking. The **Clients** list shows visible players in this instance. Click a name to go to the player once without moving their character. Collapse the list from its header or search by name when more than eight players are present.

**Esc** cancels a pending action, closes the target panel, then returns to Edit on successive presses. **Edit** restores the original spawns immediately. Watching and moving live entities leave the editor’s spawn records alone.

- Run local Spire, World and the zone processes on the same host. Spire needs the configured local World console and the zone WebSocket API from [Valorith/Server #192](https://github.com/Valorith/Server/pull/192). Distributed launchers and remote database targets are unsupported.
- With authentication enabled, the default connection requires a Spire administrator. For a selected connection, its owner or users with read access to **Sage Live Positions** can watch, including administrators who have that grant. On a local installation without authentication, anyone with access to Spire can view enabled zones. Keep access limited to trusted users.
- Persist `Zone:EnableSpireLivePositions` in the intended ruleset, reload the affected zones' rules, then reopen the zone in Sage. The rule defaults to false. A missing or disabled rule hides **Live**. Spire reads the saved ruleset when the scene loads and skips World and zone connections while disabled.
- Sage lists only running instances that match the zone version open in the editor. The base zone uses version 0. Spire checks nonzero instance IDs against `instance_list` when listing instances and opening a stream.
- The running zone checks its rule, zone ID, version and instance on each request. Disabling and reloading the rule stops the feed. Hidden players are omitted. If a stream ends, exit and reopen **Live** to reconnect.

Sage shares a posed model across actors with matching race, gender and skin. It moves and rotates each model without copying equipment or playing per-character animations. A directional marker appears while a model loads and for unavailable or invisible models. A repop replaces the previous actors, and an illusion updates the model even when the actor keeps the same ID.

Spire shares one zone WebSocket across viewers of the same instance. It requests at most five samples per second and streams changes to the browser over HTTP. Hidden tabs release their subscriptions. When the last viewer leaves, sampling stops.

### GM actions

Enable `Zone:EnableSpireLiveActions` on the same ruleset, persist it, reload the zone’s rules and reopen Live. This second rule also defaults to false. Keep it off to provide viewing only. On an authenticated connection, an operator needs **Sage Live Positions** read and **Sage Live GM Actions** write access, or the corresponding owner or administrator access. An unauthenticated local installation accepts writes only from loopback. Do not expose it through a public proxy.

| Target | Available controls |
| --- | --- |
| Player | **Teleport**, **Heal**, **Kick**, **Kill**, **Ban account** and **Summon** from Clients. The permanent ban requires a reason and covers every character on the account. Staff and GM clients are view-only. |
| NPC | **Teleport**, **Heal**, **Depop** or **Kill**. Depop starts the normal respawn timer. Kill uses the zone’s death and quest rules and may leave a corpse. |
| Pet | **Teleport** or **Heal**. |
| NPC corpse | **Move corpse** or **Remove corpse**. Removal destroys its remaining loot. |
| Player corpse | **Move corpse**, **Return to owner** or **Restore XP**. A saved corpse keeps its new location. Recovery requires the owner to be online, visible and alive in this instance. This includes staff. A player corpse cannot be deleted here. |

- **Summon** previews an open landing spot in the current camera view. **Teleport** and **Move corpse** start with a manual pick. Select another floor point to adjust the ring. Check the name and EQ coordinates, then confirm. All moves stay in this instance.
- **Heal** takes effect immediately. Other actions require confirmation. Looting locks corpse actions. XP restoration also checks for a pending resurrection and prevents a second claim.
- If a target is replaced, the pending action closes. Spire records each dispatched request and its outcome in the event log. A lost reply leaves the outcome uncertain. Check the game before trying again.

<details>
<summary>Befallen on a local test server</summary>

| Rule disabled | Live base zone |
| --- | --- |
| ![Edit and Play without Live](images/sage/live-disabled.png) | ![NPCs in Befallen](images/sage/live-zone.png) |
| **Following a headless test player in instance 31** | **Same player after a race change** |
| ![A Human and a Dark Elf](images/sage/live-players.png) | ![The same player as a troll](images/sage/live-illusion.png) |
| **Level 7 necro neophyte at spawn 7024** | **Level 5 cracked skeleton at 7024 after a repop** |
| ![A necro neophyte](images/sage/live-before-repop.png) | ![A cracked skeleton](images/sage/live-after-repop.png) |
| **Clients and player actions** | **Saved player corpse** |
| ![Going to a headless test player](images/sage/live-clients.png) | ![Returning a corpse and restoring XP](images/sage/live-player-corpse.png) |
| **Confirming a summon** | **After the zone moved Wylin** |
| ![Previewing the landing point in Befallen](images/sage/live-summon.png) | ![Wylin at the confirmed location](images/sage/live-summoned.png) |
| **Live NPC** | **The same NPC’s corpse** |
| ![A level 2 giant rat](images/sage/live-npc-actions.png) | ![Moving or removing an NPC corpse](images/sage/live-npc-corpse.png) |

</details>

## Edit an encounter

In Edit or Play, click an NPC or its nameplate to open the encounter panels. In Play, **F8** selects a nearby NPC with compact target controls. Choose **Add** to browse assets or **SAGE** for the zone drawers, settings and export commands.

- Click **−** to minimize either panel. Click **NPC** in the top left or **Loot** in the top right to restore it with your edits intact. Sage remembers which panels are minimized as you switch NPCs during the session.
- Adjust **Level** or **Size** with the sliders or enter a value. Expand **Difficulty** for HP and damage limits. **Save NPC** updates every use of the NPC type. **Cancel** restores the preview.
- Click **+** under **Loot**, search by name or item ID, set quantity and chance, then choose **Add item**. Each copy rolls separately. The new drop applies to this NPC type and leaves other NPC types on a shared table unchanged.
- Click an item to change quantity, chance or equipment, or confirm its removal. **Advanced** opens the drop rules. Click **Loot** for the whole table. More than four items turn the icons into a scrollable list you can filter by name or ID.
- Open **Awareness** to see aggro and assist ranges on terrain. You can keep walking in Play while adjusting the encounter. Focus the scene first if you are typing into a field.
- Click a spawn member to preview it. Use **Spawn Group** to add or remove members. Click the distribution bar to adjust percentages in place. Other members split the remaining chance proportionally. Groups with conditional rules use the detailed editor.
- Choose **Move**, **Rotate** or **Scale** below the model. Open **Advanced** for coordinates, timing, rules and path grids.

## Select and place

| Action | Control |
| --- | --- |
| Find an entity | **Ctrl+K** |
| Copy a selected NPC | Hold **Ctrl** and point at the ground. Scroll to turn. Hold **Alt** to snap to the grid. The ring turns orange near another NPC. Click to stage and choose **Place copy** to save. This uses the original NPC types. |
| Make a unique NPC | Hold **Ctrl+Shift** when clicking the ground, then choose **Place unique NPC**. This creates a new NPC type for the visible member in its own spawn group. |
| Open pinned or recent assets | **Shift+Insert** or **Shift+click Add** opens favorites. **Alt+click Add** opens recent placements. Press **1–9** to choose an asset. |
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

**Edit history** keeps up to 40 changes for the zone session. **Ctrl+Z** and **Ctrl+Y** cover supported field and layout changes, single NPC placements, copies and deletions, spawn group changes and quick loot edits. Undoing placement removes the spawn point and keeps the NPC type and group. Restoring a deleted point requires the same server process, user and connection, an available restore receipt and an unused spawn ID. Conditional loot removals, advanced inventory edits, route changes and multi-object creation or deletion are outside this history. If a save conflicts or its result is uncertain, reload and check the affected records before repeating it.
