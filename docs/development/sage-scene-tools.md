# Editing a zone in the Game Editor

Start from the [Norrath map](game-editor-atlas.md) to find a zone, place your Play character or locate a player or NPC. **Map** returns to the zone map. The house beside **Spire Game Editor** returns to the Spire homepage.

Open **Scene tools** in the toolbar in Edit or Play. To try a layout without saving, select a spawn, press **T**, drag an axis, then cancel. In Play, you can walk while browsing, placing and transforming content. If an inspector frames a distant record, focus the scene and move to return to your player.

The gold tab marks the current mode. Choose **Play** to enter the zone or **Edit** to return to the editor camera. In Play, click the runner to adjust speed. **Esc** dismisses the active tool first. Open **Game Editor → Spawns** or an NPC’s **Spawn settings → Spawn editor** for the full encounter controls. Switching zones ends Play.

## Watch a running zone

**Live** shows the positions and headings of players, NPCs, pets and corpses with race models from your EverQuest installation. Cyan rings mark players, gold rings mark NPCs, purple rings mark pets and coral rings mark corpses. Nearby NPCs use Edit’s nameplates and level badges with their current name and level.

Moving players, NPCs and pets turn toward their path and use their model’s walk cycle. If a model has no usable walk, the editor tries its run or swim cycle, then keeps its standing pose. Turns in place, vertical lifts and corpse moves do not trigger walking. Large jumps snap to the reported position. A repop or illusion uses the new model’s animations.

Choose the base zone or a running instance. Click a model, marker or nameplate to open its panel. **Follow** tracks the selected entity. **Free camera** stops tracking.

With **Play** and **Live** active, the people icon shows the number of visible players in this instance. Open **Zone players** and choose a name for available actions. **Go To** moves the camera once and leaves your Play character in place. Outside Play, choose a name in **Clients** to move the camera directly. Both lists offer search above eight players.

Fighters have a red glow inside their ground ring and a red edge on nearby models. Combat follows the zone's reports, including while a character stands still. Older servers without combat data still show positions.

You can start **Play** while watching **Live**, or open **Live** from Play. In Play, going to a player or following a target temporarily moves the camera while your model stays put. Close the panel to return to your character. **Play ×** returns to free camera in the same instance. Clicking **Live** again stops watching and keeps you in Play.

**Esc** backs out of the current action or selection, then exits Play and Live on successive presses. **Edit** restores the original spawns immediately. Watching and moving live entities leave the editor’s spawn records alone.

Live replaces the visible spawn layer while you watch. Actors with matching race, gender and skin share a model and GPU animation data. Equipment is omitted. A repop, recycled ID or illusion updates the body, nameplate and available actions. An active confirmation cannot transfer to a replacement.

**Loading models** counts each distinct appearance once, even when several actors share it. The total can change as actors enter or leave the zone. You can select a directional marker or use **Clients** while models load. If a model is unavailable, its marker stays selectable after the meter closes.

The editor converts missing models locally. It prioritizes the selected actor and nearby appearances. A crowded zone can take tens of seconds on the first visit. Subsequent visits reuse the converted models and textures. Reopening Live in the same scene also reuses compatible walk cycles. After replacing files in your EverQuest directory, use **Reload** to refresh the file listing.

### Enable Live

1. Install the matching [Valorith/Server change](https://github.com/Valorith/Server/pull/192). Spire needs the World console and the zone WebSocket API. Keep both private. The browser connects only to Spire.
2. Persist `Zone:EnableSpireLivePositions` on the intended ruleset and reload rules in the affected zones. Reopen the scene. A missing or false rule hides **Live**. Spire checks the saved zone ruleset before contacting World or the zone. The running zone checks its own rules with every request.
3. For a read-only view, leave `Zone:EnableSpireLiveActions` off. Enable it on the same ruleset to allow GM actions. Both rules default to false.
4. Give viewers **Game Editor Live Positions** read access to the selected connection. Give operators both that grant and **Game Editor Live GM Actions** write access. Connection owners have both. A Spire administrator using someone else’s connection also needs the corresponding grants.

**Desktop or local installation** — With all three hosted settings unset, Spire uses the local server configuration and a loopback World console. Anonymous access requires a direct loopback connection, including a local Host and browser origin. Keep unauthenticated Spire private. With authentication, the default connection requires a Spire administrator. A selected connection must belong to a Spire administrator and match the configured game and content databases. If content is in a separate database, select a saved connection with both databases configured.

### Hosted installations

Serve the Game Editor and its API on the same HTTPS origin. For standalone hosting, use a Spire directory outside the game configuration tree. Set `APP_ENV=production` in Spire’s `.env`, configure authentication and use distinct private values for `APP_KEY` and `JWT_SECRET_KEY`. Live requires a signed-in user and a nonempty signing key. Check that `/api/v1/app/env` reports `data.env` as `production` and `data.is_spire_initialized` as true.

Standalone production skips local authentication settings. Configure GitHub sign-in with `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, then verify `data.features.github_auth_enabled` in the environment response. The editor hides hosted Live if no authentication provider is advertised. Set `VUE_APP_FRONTEND_BASE_URL` to the public Spire origin and `GITHUB_REDIRECT_CALLBACK` to `/auth/github/callback` on that same origin, including the scheme and host. If you use a separate frontend origin for development, update the frontend first so it can accept the session in the URL fragment.

Select the operator-managed connection for this World. A zone’s player dots require **Game Editor Live Positions** read access. World totals also require **Server Zone Servers** read access. The editor skips background requests for Edit data the viewer cannot read. Without zone read access, the editor uses its bundled zone list. Grant zone read access if viewers need a custom zone or version missing from that list.

Hosted read-only mode (`IS_HOSTED_READ_ONLY_MODE=1`) disables all Live commands, including for the connection owner. Commands reach World directly, so the database middleware alone cannot enforce that boundary.

Set the following variables on the **Spire process**, then restart it. The browser cannot choose a console, proxy or zone address.

| Variable | Setting |
| --- | --- |
| `SPIRE_LIVE_CONNECTION_ID` | Positive ID of the trusted connection in `spire_server_database_connections`. Required for hosting. Use the connection ID, distinct from the ID of a user’s membership. |
| `SPIRE_LIVE_WORLD_PORT` | World’s console port on the game host. Defaults to `9000`. |
| `SPIRE_LIVE_SOCKS5_PORT` | Port of a private SOCKS5 listener on Spire’s `127.0.0.1`. Leave unset when World and the zones are on Spire’s loopback network. |

Hosted Live requires a complete configuration and exactly one active membership for the signed-in user. That membership must match the pin. If two tabs select connections at once, reselect the intended connection and reconnect. Use one World per Spire process. World and its zones must be reachable on the same game-host loopback interface. A fleet spread across different zone hosts is unsupported.

**Separate Spire and game hosts** — Run a supervised [SSH dynamic forward](https://man.openbsd.org/ssh.1) from the Spire host to the game host. For example, after verifying and provisioning the host key, run the following under a dedicated service account and set `SPIRE_LIVE_SOCKS5_PORT=1088`.

```sh
ssh -NT -D 127.0.0.1:1088 -o BatchMode=yes -o StrictHostKeyChecking=yes \
  -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 \
  spire-live@game.example.com
```

Limit that SSH account to local forwarding and use [PermitOpen](https://man.openbsd.org/sshd_config.5) to allow only the World console and the exact configured zone API destinations on `127.0.0.1`. Disable shell and other session access. The local SOCKS listener has no client authentication. Isolate it with Spire in a private network namespace or on a host reserved for trusted services. The forward carries Live console and WebSocket traffic. Configure Spire’s database access separately. A failed forward never falls back to a local game server.

**Reverse proxy** — Preserve the bearer header, Host, HTTPS scheme and client forwarding headers. Stream `/api/v1/eqemuserver/live-positions` without response buffering or caching. Spire sends `X-Accel-Buffering: no`. For [nginx](https://nginx.org/en/docs/http/ngx_http_proxy_module.html), set `proxy_buffering off` on that route and allow responses lasting two minutes. Exclude `/api/v1/eqemuserver/live-action` and `/api/v1/eqemuserver/live-zone-start` from automatic proxy retries.

**Game assets** — Use a browser that supports the [directory picker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker) in a secure context. Select the EverQuest directory on the machine running the browser. The hosted editor uses browser file handles and local asset conversion. It ignores saved server paths and does not use Spire’s local filesystem bridge.

The editor converts S3D and EQG character archives in the browser. It uses one decoder when the browser reports fewer than six logical processors, omits the processor count or reports less than 8 GB of memory. Otherwise it can use up to three decoders on six or seven logical processors and up to four on eight or more. A single archive can use a separate texture helper. If the helper is unavailable, the decoder finishes the batch.

Identical images with the same shader share a conversion within each batch. The editor can decode archives while saving earlier results. It saves textures before publishing their models. With multiple decoders, up to two additional workers can write textures to the browser’s origin private file system (OPFS). Workers that write files receive only the generated texture cache directory handle. The EverQuest root handle and Spire credentials stay on the page. Conversion requires no additional game server requests.

Deploy the character conversion and texture writer bundles alongside the other Game Editor assets. If your content security policy restricts workers, allow `'self'` in `worker-src`. Idle workers shut down after 15 seconds. If the browser blocks all workers, the editor converts characters in the foreground, which can cause brief pauses.

### Connections and recovery

- The editor lists running instances of the open zone version. The base zone uses version 0. Spire checks nonzero IDs against `instance_list`. Hidden players are omitted.
- Spire shares one WebSocket per watched instance. It requests positions every 200 ms locally or 230 ms through the forward, subject to response time. New viewers receive a snapshot. Existing viewers keep receiving changes over a streaming HTTP response. Hidden tabs release their subscriptions. Sampling ends when the last viewer leaves.
- A lost stream clears stale targets and reconnects after 0.8, 2.5, 5 and 10 seconds. Another valid frame after ten seconds of service restores the retry budget. **Reconnect** checks the selected instance again. If it has disappeared, the editor selects an available instance or shows **Zone offline**. **Session expired** offers **Sign in**. Disabling the rule and reloading the zone ends the stream.
- Each stream renews after 105–120 seconds. Spire rechecks access on renewal and before every GM action. Viewing is limited to 16 simultaneous streams per account, 64 per instance and 256 per process. Each account can have two GM commands in flight, with 16 across Spire. A rate-limited command never reaches the zone.
- Changing accounts in another tab ends Live and dismisses pending confirmations. Reopen the Game Editor to load the new account’s permissions. If Spire denies an action after a permissions change, the GM controls disappear. Camera navigation remains available while you can view the stream. Reconnect after access is restored.

### Zone controls

Open a zone map, Edit, Play or Live. Select **Start zone** and confirm the name to start an offline base. With another instance selected, the button reads **Start base zone**. Opening a map, entering Play, enabling NPCs and refreshing never start a zone.

| Control | Effect |
| --- | --- |
| **Refresh zone** or **Reconnect** | Read the current state. Use this after an uncertain reply. Spire never repeats the command automatically. |
| **Online** or **Active** | Check whether the base is permanent, occupied or empty. Active means this editor is keeping it awake. |
| **Keep active** | Confirm to keep an existing dynamic base simulating without players. **Release hold** stops this editor’s renewals. |
| **Stop** or **Restart** | Confirm a fresh check of an empty dynamic base. World and the worker reject locked, occupied or changed targets, including incoming players. Restart waits for the old base to unload before requesting one replacement. If only the stop succeeds, the editor reports that outcome. |

**No idle zone server is available.** An empty zone has no players but still uses a worker. An idle worker is free to load a zone. On another map, open **Online** or **Active** and confirm **Stop** for an **Empty dynamic zone**, or ask an admin to add capacity. **Release hold** only ends renewals. It doesn’t stop the zone immediately. Once a worker is free, try **Start zone** again.

These controls require version 0, both Live grants, a writable installation and the two Live rules enabled in World and on the zone. Reload the rules in both places. Provision at least one idle dynamic worker. Update all workers and World together for the full controls. The editor avatar occupies no character or client slot.

Starting a zone keeps it active while you move between views of that same base. Changing zone, instance or account, returning to Norrath, hiding the tab or leaving the editor releases the hold. After 20 seconds without a renewal the normal idle and shutdown settings apply. Other operators and quest activity remain independent.

The existing position stream carries renewals and Spire rechecks the grant every ten seconds. Without a stream, a visible editor with a hold sends a small keep request after eight seconds without an acknowledgement. This does not sample actors. Ordinary Edit and Play check availability once and never poll an offline zone in the background.

Spire checks the saved rules, installation and operator access before dispatch. It records confirmed requests and results under `SAGE_LIVE_ZONE_START`, `SAGE_LIVE_ZONE_HOLD`, `SAGE_LIVE_ZONE_STOP` and `SAGE_LIVE_ZONE_RESTART`. A user can request a start once every five seconds. Start and destructive controls cannot overlap. Each command targets a single boot so a recycled worker cannot inherit an old command.

### GM actions

| Target | Available controls |
| --- | --- |
| Player | **Equipment & bags**, **Give Item**, **Teleport**, **Heal**, **Kick**, **Kill**, **Ban account** and, in Play, **Summon**. **Equipment & bags** shows stats, coin, equipped items and bag contents, with drag-and-drop moves for authorized operators. The permanent ban requires a reason and covers every character on the account. Staff and GM clients are view-only. |
| NPC | **Actual loot**, **Teleport**, **Heal**, **Depop** or **Kill**. **Actual loot** shows and edits the real items and coin currently carried by that spawned NPC (not its database loot table), including equip state and augments. Depop starts the normal respawn timer. Kill uses the zone’s death and quest rules and may leave a corpse. |
| Pet | **Actual loot** (read-only), **Teleport** or **Heal**. |
| NPC corpse | **Actual loot**, **Move corpse** or **Remove corpse**. Removal destroys its remaining loot. |
| Player corpse | **Move corpse**, **Return to owner** or **Restore XP**. A saved corpse keeps its new location. Recovery requires the owner to be online, visible and alive in this instance. This includes staff. A player corpse cannot be deleted here. |

- To **Summon** a player, enter **Play** and walk to the destination. Open **Zone players**, choose a player and select **Summon**. Check the name, then confirm. The player arrives at your Play character’s feet at the moment you confirm, even in first person. Leaving Play cancels an unconfirmed summon. No in-game GM character is required.
- **Give Item** checks the live inventory. Search by item name or enter the item ID, choose an empty general slot or cursor, then confirm with **Give Item**. The zone checks the player and the slot again. If the slot changed, reopen **Give Item** to refresh the list. This command cannot replace an occupied item.
- **Teleport** and **Move corpse** preview the floor under the pointer. Click a valid surface to place the ring, select another point to adjust it, check the EQ coordinates and confirm. All moves stay in this instance.
- **Heal** takes effect immediately. Other actions require confirmation. Looting locks corpse actions. XP restoration also checks for a pending resurrection and prevents a second claim.
- If a target is replaced, the pending action closes. A dispatched action can still complete after you leave Live. Spire records an attempt before dispatch and waits for the zone’s reply even if you close the panel. If the audit update fails, check the Spire service log for the event ID and result. Spire never retries a command automatically.
- For an unknown result, check the game and audit log before trying again. If **Restore XP** reports an unconfirmed character save, the player already received the XP in memory. Verify the saved balance before taking further action.
- Spire stores the target, instance and any destination in the connection audit log. Ban reasons stay in the game account record. Configured connection and monitoring webhooks get the event ID, action and outcome alongside the usual connection and operator names. They receive no player names or coordinates from Live. Spire blocks deletion of the pinned connection. Archive the audit history before unpinning and deleting it, since ordinary connection deletion also removes its events.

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
