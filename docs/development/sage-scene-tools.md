# Editing a zone in the Game Editor

Start from the [Norrath map](game-editor-atlas.md) to find a zone, place your Play character or locate a player or NPC. **Map** returns to the zone map. The house beside **Spire Game Editor** returns to the Spire homepage.

Open **Scene tools** in the toolbar in Edit or Play. To try a layout without saving, select a spawn, press **T**, drag an axis, then cancel. In Play, you can walk while browsing, placing and transforming content. If an inspector frames a distant record, focus the scene and move to return to your player.

The gold tab marks the current mode. Choose **Play** to enter the zone or **Edit** to return to the editor camera. In Play, click the runner to adjust speed. **Esc** dismisses the active tool first. Open **Game Editor → Spawns** or an NPC’s **Spawn settings → Spawn editor** for the full encounter controls. Switching zones ends Play.

## Watch a running zone

**Live** shows the positions and headings of players, NPCs, pets and corpses with race models from your EverQuest installation. Cyan rings mark players, gold rings mark NPCs, purple rings mark pets and coral rings mark corpses. Nearby NPCs use Edit’s nameplates and level badges with their current name and level.

Moving players, NPCs and pets turn toward their path and use their model’s walk cycle. If a model has no usable walk, the editor tries its run or swim cycle, then keeps its standing pose. Turns in place, vertical lifts and corpse moves do not trigger walking. Large jumps snap to the reported position. A repop or illusion uses the new model’s animations.

Choose the base zone or a running instance. Click a model, marker or nameplate to open its panel. **Follow** tracks the selected entity. **Free camera** stops tracking.

With **Play** and **Live** active, the people icon shows the number of visible players in this instance. Open **Zone players** and choose a name for available actions. **Go To** moves the camera once and leaves your Play character in place. Outside Play, choose a name in **Clients** to move the camera directly. Both lists offer search above eight players.

Red halos on the zone map and red highlights in 3D show sampled combat. The zone checks engagement and aggro, plus signs of attacks between visible PvP opponents or duelists. A PvP flag or duel alone won’t trigger the highlight. Brief attacks can fall between samples. The indicator is for display only. Older Live servers can show positions without combat.

You can start **Play** while watching **Live**, or open **Live** from Play. In Play, going to a player or following a target temporarily moves the camera while your model stays put. Close the panel to return to your character. **Play ×** returns to free camera in the same instance. Clicking **Live** again stops watching and keeps you in Play.

**Esc** backs out of the current action or selection, then exits Play and Live on successive presses. **Edit** restores the original spawns immediately. Watching and moving live entities leave the editor’s spawn records alone.

Live replaces the visible spawn layer while you watch. Actors with matching race, gender and skin share a model and GPU animation data. Equipment is omitted. A repop, recycled ID or illusion updates the body, nameplate and available actions. An active confirmation cannot transfer to a replacement.

**Loading models** counts each distinct appearance once, even when several actors share it. The total can change as actors enter or leave the zone. You can select a directional marker or use **Clients** while models load. If a model is unavailable, its marker stays selectable after the meter closes.

The editor converts missing models locally. It prioritizes the selected actor and nearby appearances. A crowded zone can take tens of seconds on the first visit. Subsequent visits reuse the converted models and textures. Reopening Live in the same scene also reuses compatible walk cycles. After replacing files in your EverQuest directory, use **Reload** to refresh the file listing.

### Enable Live

1. Upgrade World and all zone workers together with the matching [Valorith/Server change](https://github.com/Valorith/Server/pull/192). Keep the World console and zone WebSocket API private. The browser connects only to Spire.
2. Both rules default to **off**. Save `Zone:EnableSpireLivePositions` on the intended ruleset for viewing and inspection. Add `Zone:EnableSpireLiveActions` for edits and GM actions. Reload rules in affected zones and reopen the scene. [Zone controls](#zone-controls) also need both rules loaded in World.
3. Grant **Game Editor Live Positions** read access on the selected connection only to viewers who may inspect visible players’ stats, inventory and coin as well as NPC loot. Operators also need **Game Editor Live GM Actions** write access. Connection owners have both. Spire administrators using someone else’s connection need the corresponding grants.

Spire checks access and saved rules before contacting World or a zone. A missing or disabled positions rule hides **Live**. The zone enforces its runtime rules and runs no Live scans or combat sampling when observation is off. Inventory and loot are fetched only on demand. A failed database lookup returns a temporary error and never counts as disabled.

**Desktop or local installation** — With all three hosted settings unset, Spire uses the local server configuration and a loopback World console. Anonymous access requires a direct loopback connection, including a local Host and browser origin. Keep unauthenticated Spire private. With authentication, the default connection requires a Spire administrator. A selected connection must belong to a Spire administrator and match the configured game and content databases. If content is in a separate database, select a saved connection with both databases configured.

### Hosted installations

Serve the Game Editor and its API on the same HTTPS origin. For standalone hosting, use a Spire directory outside the game configuration tree. Set `APP_ENV=production` in Spire’s `.env`, configure authentication and use distinct private values for `APP_KEY` and `JWT_SECRET_KEY`. Live requires a signed-in user and a nonempty signing key. Check that `/api/v1/app/env` reports `data.env` as `production` and `data.is_spire_initialized` as true.

Standalone production skips local authentication settings. Configure GitHub sign-in with `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, then verify `data.features.github_auth_enabled` in the environment response. The editor hides hosted Live if no authentication provider is advertised. Set `VUE_APP_FRONTEND_BASE_URL` to the public Spire origin and `GITHUB_REDIRECT_CALLBACK` to `/auth/github/callback` on that same origin, including the scheme and host. If you use a separate frontend origin for development, update the frontend first so it can accept the session in the URL fragment.

Select the operator-managed connection for this World. World totals additionally require **Server Zone Servers** read access and can include hidden GMs and offline traders absent from the zone map. Without zone read access, the editor uses its bundled zone list. Grant zone read access for custom zones or versions missing from that list.

Hosted read-only mode (`IS_HOSTED_READ_ONLY_MODE=1`) allows authorized inspection but disables Live edits, GM actions and zone controls, even for the connection owner.

Set the following variables on the **Spire process**, then restart it. The browser cannot choose a console, proxy or zone address.

| Variable | Setting |
| --- | --- |
| `SPIRE_LIVE_CONNECTION_ID` | Positive ID of the trusted connection in `spire_server_database_connections`. Required for hosting. Use the connection ID, distinct from the ID of a user’s membership. |
| `SPIRE_LIVE_WORLD_PORT` | World’s console port on the game host. Defaults to `9000`. |
| `SPIRE_LIVE_SOCKS5_PORT` | Port of a private SOCKS5 listener on Spire’s `127.0.0.1`. Leave unset when World and the zones are on Spire’s loopback network. |

Hosted Live requires exactly one active membership matching the pin. If two tabs select connections at once, reselect the intended connection and reconnect. Partial hosted settings disable Live without falling back to a local installation. Use one World per Spire process. World and all workers must be reachable on the same game-host loopback interface. A fleet spread across different zone hosts is unsupported.

**Separate Spire and game hosts** — Run a supervised [SSH dynamic forward](https://man.openbsd.org/ssh.1) from the Spire host to the game host. For example, after verifying and provisioning the host key, run the following under a dedicated service account and set `SPIRE_LIVE_SOCKS5_PORT=1088`.

```sh
ssh -NT -D 127.0.0.1:1088 -o BatchMode=yes -o StrictHostKeyChecking=yes \
  -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 \
  spire-live@game.example.com
```

Limit that SSH account to local forwarding and use [PermitOpen](https://man.openbsd.org/sshd_config.5) to allow only the World console and the exact configured zone API destinations on `127.0.0.1`. Disable shell and other session access. The local SOCKS listener has no client authentication. Isolate it with Spire in a private network namespace or on a host reserved for trusted services. The forward carries Live console and WebSocket traffic. Configure Spire’s database access separately. A failed forward never falls back to a local game server.

**Reverse proxy** — Preserve the bearer header, `X-Spire-Live-Boot`, Host, HTTPS scheme and client forwarding headers. Stream `/api/v1/eqemuserver/live-positions` without buffering or caching. For [nginx](https://nginx.org/en/docs/http/ngx_http_proxy_module.html), set `proxy_buffering off` and allow two-minute responses. Disable automatic proxy retries for `/api/v1/eqemuserver/live-action`, `/api/v1/eqemuserver/live-inventory`, `/api/v1/eqemuserver/live-zone-start` and `/api/v1/eqemuserver/live-zone-control`.

**Game assets** — Use a browser that supports the [directory picker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker) in a secure context. Select the EverQuest directory on the machine running the browser. The hosted editor uses browser file handles and local asset conversion. It ignores saved server paths and does not use Spire’s local filesystem bridge.

The editor converts S3D and EQG character archives in the browser. It uses one decoder when the browser reports fewer than six logical processors, omits the processor count or reports less than 8 GB of memory. Otherwise it can use up to three decoders on six or seven logical processors and up to four on eight or more. A single archive can use a separate texture helper. If the helper is unavailable, the decoder finishes the batch.

Identical images with the same shader share a conversion within each batch. The editor can decode archives while saving earlier results. It saves textures before publishing their models. With multiple decoders, up to two additional workers can write textures to the browser’s origin private file system (OPFS). Workers that write files receive only the generated texture cache directory handle. The EverQuest root handle and Spire credentials stay on the page. Conversion requires no additional game server requests.

Deploy the character conversion and texture writer bundles alongside the other Game Editor assets. If your content security policy restricts workers, allow `'self'` in `worker-src`. Idle workers shut down after 15 seconds. If the browser blocks all workers, the editor converts characters in the foreground, which can cause brief pauses.

### Connections and recovery

- The editor lists running instances of the open zone version. The base zone uses version 0. Spire checks nonzero IDs against `instance_list`. Hidden players are omitted.
- If a running zone unloads before its first update, the editor checks once more for an instance. A confirmed offline base offers **Start zone** to eligible operators. A normal stream renewal keeps the selected target and pauses changes until the next snapshot confirms the target and your permissions.
- Spire shares one WebSocket per watched instance. It requests positions every 200 ms locally or 230 ms through the forward, subject to response time. New viewers receive a snapshot. Existing viewers keep receiving changes over a streaming HTTP response. Hidden tabs release their subscriptions. Sampling ends when the last viewer leaves.
- A lost stream clears stale targets and reconnects after 0.8, 2.5, 5 and 10 seconds. If World itself is unreachable, an open Live view keeps checking for it every 3 to 30 seconds, then waits up to two minutes for the zone to register again. Another valid frame after ten seconds of service restores the retry budget. **Reconnect** checks the selected instance again. If it has disappeared, the editor selects an available instance or shows **Zone offline**. **Session expired** offers **Sign in**. Disabling the rule and reloading the zone ends the stream.
- Each stream renews after 105–120 seconds. Spire rechecks access on renewal and before every GM action. Viewing is limited to 16 simultaneous streams per account, 64 per instance and 256 per process. Each account can have two GM commands in flight, with 16 across Spire. A rate-limited command never reaches the zone.
- Changing accounts in another tab ends Live and dismisses pending confirmations. Reopen the Game Editor to load the new account’s permissions. If Spire denies an action after a permissions change, the GM controls disappear. Camera navigation remains available while you can view the stream. Reconnect after access is restored.

### Zone controls

Zone controls on the map and in Edit, Play and Live target only the base zone (version 0, instance 0). They require both Live grants, both rules in World and the zone, and a writable installation. Opening a view, showing NPCs or refreshing never starts a zone or opens a hold. Your editor avatar occupies no player slot. Select the base instance to hold, stop or restart it. A different instance keeps those controls hidden across the map and 3D views.

| Control | Effect |
| --- | --- |
| **Start zone** | Confirm the named offline base. With another instance selected, the button reads **Start base zone**. World assigns an idle dynamic worker to the unlocked base. |
| **Online** or **Active** | Check whether the base is permanent, occupied or empty. **Active** means this editor is renewing a hold. |
| **Keep active** | Confirm to keep a running dynamic base simulating without players. **Release hold** ends this editor’s renewals immediately. |
| **Stop** or **Restart** | Confirm an empty dynamic base. World and the worker check the current boot, locks, players and incoming transfers. Stop unloads the zone and leaves the worker running. Restart requests one replacement after World releases the old assignment. |
| **Refresh zone** or **Reconnect** | Check an uncertain outcome. A restart can stop the original zone without starting its replacement. |

**No idle zone server is available.** Start needs an unassigned worker. An empty zone still occupies one. On another map, open **Online** or **Active** and confirm **Stop** for an **Empty dynamic zone**, or add dynamic workers through the launcher. Releasing a hold does not free a worker immediately. Try **Start zone** again once capacity is available. Spire limits starts to one per user every five seconds.

A new tracked start or restart opens a hold for that boot. An existing reservation grants no hold. You can switch between views of the same base. Changing zone, instance or account, returning to Norrath, hiding the tab or leaving the editor ends your renewals. Other operators can still renew the same hold. After 20 seconds without renewal, normal idle and shutdown rules apply. Quest overrides remain independent.

The position stream carries renewals and Spire rechecks the operator’s grant every ten seconds. After eight seconds without an acknowledgement, a visible editor can renew the same boot without sampling actors. Only **Keep active** can reopen an expired hold on a running base.

During a mixed upgrade, World can advertise Start alone. Until all connected workers support zone control, Spire uses the older start command. Only a compatible position stream can renew that start. Update the full pool for status, independent renewals, **Keep active**, **Stop** and **Restart**.

| Starting Oasis of Marr | Managing a running, empty zone |
| --- | --- |
| ![Confirm the zone name before starting it](images/sage/game-editor-zone-start.png) | ![Release a hold, restart or stop an empty dynamic zone](images/sage/game-editor-zone-controls.png) |

### GM actions

| Target | Available controls |
| --- | --- |
| Player | **Equipment & bags**, **Give Item**, **Teleport**, **Heal**, **Kick**, **Kill**, **Ban account** and, in Play, **Summon**. Visible staff and GMs are view-only. A permanent ban requires a reason and covers the whole account. |
| NPC | **Actual loot**, **Teleport**, **Heal**, **Depop** or **Kill**. Depop starts the normal respawn timer. Kill follows zone death and quest rules and may leave a corpse. |
| Pet or swarm pet | **Actual loot** (read-only), **Teleport** or **Heal**. |
| NPC corpse | **Actual loot**, **Move corpse** or **Remove corpse**. Removal destroys the remaining loot. |
| Saved player corpse | **Move corpse**, **Return to owner** or **Restore XP**. The new location persists. Live cannot inspect its contents or delete it. |

**Heal** is immediate. The other GM commands in the target panel ask for confirmation. Looting blocks all corpse changes. Return and XP recovery require a visible, living owner in this instance, including staff. A pending resurrection or an already claimed award blocks XP recovery.

- For **Teleport** or **Move corpse**, click a valid surface, adjust the ring and confirm the EQ coordinates. All moves stay in the selected instance.
- To **Summon** a player, walk to the destination in **Play**. Open **Zone players**, select a name and confirm **Summon**. The destination is your Play character’s feet at confirmation, even in first person. Leaving Play cancels a pending confirmation.
- **Give Item** checks the live inventory. Search by name with item read access or enter an item ID. Choose an empty general slot or an empty cursor and confirm **Give Item**. Bags require a general slot. If the slot filled, reopen the panel. This command cannot replace an item.

### Player inventory and NPC loot

Live read access lets you open **Equipment & bags** or **Actual loot** for a snapshot from `live-inspect`. Use **Refresh** to check for changes. Edits through `live-inventory` require both Live rules, both grants and an eligible target. They affect the game directly and have no editor undo.

- **Equipment & bags** shows stats, carried coin, equipment, general slots supported by the client, the visible cursor and bag contents. Banks and queued cursor items are outside Live. Operators can set coin, place, replace or remove items, and edit charges, attunement, tint and augments.
- Drag an item or choose **Move** to move or swap it between compatible slots. Moves exclude the cursor. A queued item or a bag on the cursor locks that slot. Cursor bags and their contents are read-only.
- The server checks equipment slots, race, class, deity and required level. Equipping an attuneable item binds it to the character. A worn attuneable item must stay bound.
- Trading, looting and Bazaar trader or buyer mode make the player’s inventory read-only. Dead, zoning, hidden and offline players drop out of the feed. A nonempty bag cannot be replaced. **Delete Bag & Contents** requires confirmation and destroys every item inside.
- **Actual loot** edits items and coin on the selected NPC or NPC corpse. Spawn records and loot tables stay unchanged. Treat changes as specific to this spawn. A repop or restart can replace its loot. Enter 0–32,766 charges for a non-stackable item, or 1 through the supported stack size for a stack. Only living NPCs can equip loot. If an item cannot be equipped, the edit fails. Pets, NPCs resuming from suspension and corpses being looted are read-only.
- **Clear All** asks for confirmation and removes all loot items, including filtered-out rows. Coin stays unchanged. Other edits in these two windows, including individual removals and drag-and-drop swaps, apply without another prompt.

| Target in Play | Inspect and edit |
| --- | --- |
| ![Orc priest in a running Oasis of Marr](images/sage/game-editor-npc-actions.png) | ![Coin and rolled items on that orc](images/sage/game-editor-npc-loot.png) |
| ![Player in combat with the GM menu open, using a simulated hosted feed](images/sage/game-editor-player-actions.png) | ![Editing a stack in the same simulated player's backpack](images/sage/game-editor-player-inventory.png) |

The Oasis screenshots use a local EQEmu server. The player examples use a simulated hosted session.

### Command results and audit

Spire records an attempt before dispatch. If that write fails, the command stays unsent. The connection log stores request details and reported status under `SAGE_LIVE_ACTION`, `SAGE_LIVE_INVENTORY`, `SAGE_LIVE_ZONE_START`, `SAGE_LIVE_ZONE_HOLD`, `SAGE_LIVE_ZONE_STOP` or `SAGE_LIVE_ZONE_RESTART`. It excludes inspections, status reads, hold renewals and before-and-after inventory snapshots. Ban reasons stay in the game account record.

A sent command can finish after you close the panel. Spire can refresh a stale snapshot or poll a result but never automatically repeats the command. For an unknown result, refresh and check the game and audit log first. If the result update failed, check the Spire log for the event ID and status. An unconfirmed **Restore XP** save means XP was awarded in memory. Verify the saved balance before acting again.

Optional webhooks receive the connection and operator names, event ID, action and outcome, without target names, coordinates or inventory details. Spire blocks deletion of the pinned connection. Archive its audit history before unpinning and deleting it. Deletion also removes its events.

<details>
<summary>Earlier Befallen tests with player and NPC models, corpses and repops</summary>

| Rule disabled | Live base zone |
| --- | --- |
| ![Edit and Play without Live](images/sage/live-disabled.png) | ![NPCs in Befallen](images/sage/live-zone.png) |
| **Following a headless test player in instance 31** | **Same player after a race change** |
| ![A Human and a Dark Elf](images/sage/live-players.png) | ![The same player as a troll](images/sage/live-illusion.png) |
| **Level 7 necro neophyte at spawn 7024** | **Level 5 cracked skeleton at 7024 after a repop** |
| ![A necro neophyte](images/sage/live-before-repop.png) | ![A cracked skeleton](images/sage/live-after-repop.png) |
| **Clients and player actions** | **Saved player corpse** |
| ![Going to a headless test player](images/sage/live-clients.png) | ![Returning a corpse and restoring XP](images/sage/live-player-corpse.png) |
| **Summon from Play** | **After stepping aside** |
| ![Confirming Wylin’s summon beside the Play model](images/sage/live-summon.png) | ![Wylin at the Play model’s original position](images/sage/live-summoned.png) |
| **Player walking** | **NPC walking** |
| ![Wylin taking a step](images/sage/live-walk-player.png) | ![A plague rat moving down the corridor](images/sage/live-walk-npc.png) |
| **Live NPC** | **The same NPC’s corpse** |
| ![A plague rat](images/sage/live-npc-actions.png) | ![Moving or removing an NPC corpse](images/sage/live-npc-corpse.png) |

</details>

## Edit an encounter

In Edit or Play, click an NPC or its nameplate to open the encounter panels. In Play, **F8** selects a nearby NPC with compact target controls. Choose **Add** to browse assets or **Game Editor** for the zone drawers, settings and export commands.

- Click **−** to minimize either panel. Click **NPC** in the top left or **Loot** in the top right to restore it with your edits intact. The editor remembers which panels are minimized as you switch NPCs during the session.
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
