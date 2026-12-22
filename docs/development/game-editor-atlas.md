# Game Editor maps

Open **Game Editor** at `/game-editor`. Bookmarks under `/sage` still work. Select **Game Editor → Link EQ Directory** to read the maps and models in your local EverQuest installation. For a hosted Spire, open the HTTPS site in a browser that supports directory selection. The client directory stays on the computer running the browser.

Choose the house beside **Spire Game Editor** to return to the Spire homepage from the atlas, Edit, Play or Live. The editor checks for unsaved changes before leaving.

![Norrath in the Spire Game Editor](images/sage/game-editor-norrath.png)

## Find a zone

- Zoom in over a name or marker, or select it directly. Click a continent to move closer. Drag to pan, use a wheel or pinch to zoom and press **Home** to fit the map.
- Click **Find a zone** to browse the catalog or press **/** to search by name, short name or zone ID. Select the zone name for its map. Zones with the same name show their short names in parentheses.
- For a zone without a map or world pin, choose **3D** beside the desired version. You can also highlight a result with the arrow keys and press **Shift+Enter**. An exact short name followed by **Enter** still opens the base version directly.
- The expansion menu uses the loaded zone catalog. It filters world pins, player totals, search results and linked exits. Select **All expansions** to clear it.
- Select an exit label with a small diamond to visit its destination. An exit becomes clickable only when its name resolves to a unique base zone. At the full view, scroll out again after a short pause, pinch in, or choose **Norrath** to return to the world.
- **Open 3D** opens the scene overview in Edit. The larger diamond opens Edit at the zone’s safe point.
- To start **Play**, drag the gold figure onto the map and release it where you want to stand. You can also click the figure and then a destination. With the keyboard, focus **Drop into 3D**, press **Space**, pan with the arrow keys, zoom with **+** or **−**, then press **Enter**. **Esc** cancels placement.
- In 3D, the top-right minimap tracks your camera or Play character. The arrow follows the camera heading. Use **Map** to return to the zone with the previous view marked. The editor checks unsaved edits before leaving.

The world illustration covers Antonica, Odus, Faydwer, Kunark and Velious. It focuses on Classic, The Ruins of Kunark and The Scars of Velious. Some later destinations on the same continents share a marker with their earlier versions. Other realms, including Luclin and the Planes, are available through search. World pins are navigation points. Only zone maps use EQ coordinates.

A connection with zone read access supplies its own catalog. The bundled fallback has 610 records sharing 481 map names. Of those names, 470 belong to Classic through Rain of Fear and 11 are unassigned. If both catalogs are unavailable, type a local zone short name and select **Open in 3D** to open the file without a database identity.

The navigator shows a coordinate grid when no local terrain or usable map lines are available. A survey without geometry can be viewed in 2D. Entering 3D requires a compatible zone asset in the linked client.

On the test installation, 460 of the 481 names had both terrain and survey lines, eight had terrain alone, five had survey lines alone and eight used a coordinate grid. These counts describe that client’s files. Use the [local audit](#check-another-installation) to measure your own coverage.

## Players, NPCs and permissions

See [Live setup and hosted connections](sage-scene-tools.md) for the game rules, grants and deployment settings. The map and 3D camera work without Live.

- Zone player dots require **Game Editor Live Positions** read permission and the zone’s `Zone:EnableSpireLivePositions` rule. Select an instance and a player to see their details.
- For a selected player or NPC, **View in 3D** starts Play at the last reported position and enables Live for that same instance. It moves only your editor avatar. If the models overlap on arrival, the editor hides your avatar until they separate. It never follows the actor, targets a GM action or starts a zone. Dropping the gold figure starts Play with Live off.
- The editor hides possible spawns while it checks Live access. If Live is disabled or the instance has closed, you stay in local Play with a notice. The editor never substitutes a different instance. Leaving Play or opening an editor during the check cancels automatic entry.
- A red halo marks a player or NPC in combat. A group glows when any member is fighting. Open the group to identify individual combatants. The map uses the same combat data as Live in 3D, with no extra subscription.
- When players overlap, the map shows one name and the number of other players at that spot. Select the group to choose an individual by name and level, including players on different floors. Use the arrow keys and **Enter** to choose, or **Esc** to close. Zoom in to separate nearby positions.
- The browser places names and animates the teal rings using the existing player stream. The rings stay still with reduced motion enabled. The map reuses name measurements and terrain artwork as players move.
- **NPCs** starts off. On a connected zone map, turn it on to see red dots for the NPCs in the selected instance. Select a dot for the name, level, race and coordinates. Where dots overlap, use the name menu to choose by level, elevation or entity ID. With the keyboard, tab to the NPC layer, use the arrow keys and press **Enter**. **Esc** closes the panel.
- With **NPCs** on, type part of a name, an EQ spawn name, an entity ID or an NPC type ID in **Filter NPCs**. Only matching dots remain. The count includes matches beyond the current view. **Enter** and **Shift+Enter** center the next and previous matches and open their details. Use **Esc** in the field to clear it. Switching instances or turning the layer off clears the filter.
- A short line links a displaced dot to its actual position when a player or map control covers it. **View in 3D** uses the actor’s latest coordinates and elevation, even when dots overlap on separate floors.
- The **NPCs** layer shares the zone feed. It starts off and retains your choice through reconnection and a round trip to 3D in the same zone. If the feed drops, the map clears stale dots and selections and retries up to four times.
- During a scheduled renewal, the map keeps the previous NPC image for up to 500 ms while the view stays still. It clears player locations, selections and hit targets immediately. Only a fresh snapshot restores interaction.
- [Zone controls](sage-scene-tools.md#zone-controls) work on the zone map and in 3D. Use **Refresh zone** beside **Start zone** to check whether another operator has started the base. Viewers without zone controls can use **Reconnect Live**. Refreshing never starts a zone.
- **Start zone** requires confirmation. If a zone shuts down between discovery and the first map update, the editor checks once more for a running instance. It never starts a replacement automatically.
- A zone you start stays active when you return to its map. On the base instance, select **Online** to keep a dynamic zone active or confirm a stop or restart on an empty one. Viewing dots alone never requests a hold. When you return to a hidden tab, the controls remember your instance while the map reconnects.
- World counts additionally require **Server Zone Servers** read permission. They use World’s zone totals, which can include hidden GMs and offline traders. Only players visible in the selected zone stream get names and dots. Counts can differ.
- The stored permission identifiers remain `SAGE_LIVE_POSITIONS` and `SAGE_LIVE_GM_ACTIONS`. Map navigation requires no GM action grant. The atlas adds no game-server rule.
- Only a visible world map requests the summary. Spire checks grants and saved rule overrides before querying World, filters out disabled zone versions and validates the lifetime of running instances. When no zone is enabled, the check stops before World discovery. Spire still performs its own permission and rule checks.
- The overview refreshes at most once per 15 seconds per mounted login and uses the shared World discovery cache. A selected zone uses one existing Live subscription for one instance. The map coalesces movement at 500 ms, updates roster changes immediately, and discards stale identities when an entity ID is reused. Hiding the tab cancels map traffic.

| Players together in Greater Faydark (simulated feed) | Finding an orc in a running Oasis of Marr |
| --- | --- |
| ![A group of four with one player in combat](images/sage/game-editor-faydark-players.png) | ![First of 32 matching NPCs, with View in 3D](images/sage/game-editor-oasis-search.png) |
| **Select a putrid skeleton in Befallen** | **View the same NPC in Play with Live on** |
| ![Befallen map showing a level 6 putrid skeleton and its coordinates](images/sage/game-editor-befallen-npc.png) | ![The level 6 putrid skeleton at the selected location with Play and Live active](images/sage/game-editor-befallen-live.png) |

## How a map is drawn

The world illustration, parchment, terrain swatches, and pre-rendered zone terrain plates live in `frontend/eqsage-embed/public/static/atlas`. When no EverQuest directory is linked (or a local zone archive is missing), the 2D map loads its bundled watercolor terrain plate automatically while keeping the top bar and banner clear about the EQ client link and permission state. When a local EverQuest directory is linked with permission, the renderer decodes the client's own zone geometry for full-resolution terrain, local map labels, custom zones, and elevation hints. No external map service or third-party map images are required at runtime.

The renderer loads only the selected zone. It reads an existing converted GLB when possible, otherwise it parses EQG or S3D. Some maps require floor or deck models stored outside the main mesh. Those maps read their native EQG first. A short-lived worker rasterizes the top surfaces, shades relief and transfers pixels and elevation samples. The atlas never generates a 3D cache while browsing.

| South Qeynos | Befallen |
| --- | --- |
| ![South Qeynos docks, streets and exits](images/sage/game-editor-qeynos.png) | ![Dungeon passages and landmarks in Befallen](images/sage/game-editor-befallen.png) |

A raster is capped at 2,048 pixels on either side and 3,145,728 pixels overall. Each rendering pass has a 36 million sample budget. Terrain work has an eight-second budget. The renderer reads the survey in parallel and pauses the terrain timer if it needs to wait for roads. A late or missing survey leaves the terrain’s own roads intact. Switching zones cancels the previous read and terminates its worker. The zone map and minimap share one in-memory sheet. The minimap checks position at most ten times a second, and heading changes rotate the arrow independently.

The renderer checks local `maps/*.txt` and numbered layers, then optionally looks for a matching survey under the same origin’s `/eq-asset-preview-master/assets/eq-maps/`. It keeps at most eight layers per name, 65,536 line segments and 4,096 labels. It checks the survey against the decoded terrain bounds before using its paths to smooth roads. A rejected survey contributes no roads, labels or elevation hints. The renderer checks the sign of heights against local geometry separately for each layer.

A single drawing can combine multiple storeys. A mannequin placement uses a mapped line or terrain height as a hint. A player selection uses the live character’s elevation. The 3D scene checks the floor and headroom at the requested horizontal coordinates. If there is no clear landing, it opens the overview with a warning. If Play cannot stand on that floor, you stay in Edit. For stacked rooms, verify the final floor in 3D.

## Updating the editor

Build from `frontend` with `npm run build` so the Spire shell records the revision of the editor entry and stylesheet. When publishing to a separate host, upload the hashed assets before switching the entry files. Keep the previous assets available for tabs that are already open.

Spire revalidates `eqsage-embed.js` and `eqsage-embed.css` and caches the hashed chunks for 90 days. Use the same policy on a reverse proxy or CDN, include the query string in cache keys, and return 404 for missing modules. Sending the Spire HTML page for a missing script prevents the browser from loading it.

If a deployment retires an asset during startup, the editor tries a fresh entry and stylesheet once. **Retry** reloads the same page with a new asset revision. This recovery runs before the editor is interactive and never replays GM actions.

## Check another installation

Run these commands in `frontend/eqsage-embed` with Node 22 and the project dependencies installed.

```sh
node --test test/atlas*.test.mjs
node scripts/audit-zone-atlas.mjs "/path/to/EverQuest" > atlas-coverage.json
node scripts/audit-zone-atlas.mjs "/path/to/EverQuest" gfaydark befallen shipmvp
```

The read-only audit uses the bundled catalog and local files, with no HTTP fallback. It reports source type, usable terrain and line work, rejected surveys, corrected layers and sampled horizontal overlap. The overlap is a diagnostic for missing rooms. It cannot certify a floor’s elevation or visual quality.

For each zone inspect both the full extent and a 3× detail. Check for stray geometry, labels crossing doors, missing floors, clipped exits, mismatched map versions and readable routes. Compare forest shading with [Evershade Weald](https://www.mnmatlas.com/evershade-weald/), shorelines and streets with [Night Harbor](https://www.mnmatlas.com/night-harbor/), open terrain with [Shaded Dunes](https://www.mnmatlas.com/shaded-dunes/) and room contrast with [Infested Crypt](https://www.mnmatlas.com/infested-crypt/). These are visual references. The generated EQ plans vary with the quality of the installed assets.
