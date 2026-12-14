# Spire 3D editor usage audit

All 83 existing browser and API tests passed before the audit. Opening
populated zones still failed in nine of twelve cases. A completely black
armor model and a character with a stretched leg also passed the original
model checks.

The [results](#results) combine direct use, screenshots, texture pixels
and geometry checks. The main findings cover [loading](#entering-a-zone),
[terrain and scenery](#terrain-and-placed-objects), [camera jumps](#teleporting-to-a-door),
[editing](#editing-in-befallen), [models](#model-review-and-scene-rendering)
and [exports](#zone-exports). The [test instructions](#repeatable-checks)
include the empty-cache and hardware renderer checks.

## Test environment

I exercised the embedded EQ Sage editor at `/sage` in Chromium, Chrome
and Edge on Windows.
The preview loaded local client archives and a mixture of existing and newly
converted assets. Most edits used disposable API fixtures. Populated zones
used a separate local copy of twelve game world tables. I also tested
the editor against Spire's Go controllers and disposable MariaDB schemas
for Befallen and Kaesora. No live database or original game archive changed.

For a separate file transfer check I connected the production frontend to
Spire's Go file handlers on loopback. A temporary server restricted file
operations to a disposable client copy. The other endpoints used the same
editing fixtures as the preview.

During one model sweep, switching the client directory bypassed the
preview's in-memory cache. The preview regenerated 16,453 derived cache
files in the selected client's `eqsage` directory, including 423 new files.
The regenerated files remain in place. Isolated previews now keep an
independent in-memory overlay for each selected directory. A regression test
checks writes and deletes against both underlying directories.
Set `SAGE_PREVIEW_ISOLATED_CACHE=1` before starting `npm run serve:sage-preview`
to use the same isolation. Regular preview runs still write generated files
to the selected client.

Two other runs requested a copy without the required cache directories.
The QA runner silently chose a populated client, so I excluded both runs
from the clean-start results. The runner now stops if an explicitly
selected client is incomplete. I repeated the zone check on three separate
copies with empty cache directories and confirmed the paths in the run plans.
The third copy included all 2,140 S3D and EQG archives. After visiting
all twelve zones its cache directories still contained zero files on disk.

## Results

| Check | Passed |
| --- | --- |
| Populated zones | 36 visits across 12 zones, three visits each |
| Empty cache at startup | Three passes of 12 populated zones, including South Qeynos |
| Race audit | 758 models, 1,955 appearance variants and 232 face choices |
| Model Review catalog | 1,671 individual selections in WebGL and WebGPU |
| Saved visual comparisons | 57 model checks and 48 checks from earlier review feedback |
| Browser and API | 175 Playwright tests on a clean build, no skips or retries |
| Edge at 150% display scaling | All 151 UI tests repeated on Windows, no skips or retries |
| Editor and QA unit tests | 71 editor tests and 133 QA tests |
| Database-backed regression tests | 23 Go tests |

The race audit tested all 758 of the 820 mapped codes with a matching
GLB in the starting cache. The other 62 had no file under that code.
The separate Model Review check opened all 820 entries, including aliases,
props and guides, then exercised additional bodies and attachments.

In both the clean-start and populated-cache runs the 12 zones contained
2,725 spawn rows. Of those, 22 had no associated NPC type. All 2,703
requested actors loaded, including 37 guides for invisible actors. None
used a fallback model. The 518 door records included 180 intentionally
hidden doors. All 338 visible doors loaded. Across all three visits to
each zone, 8,109 actors loaded and all 110,922 texture slots were ready.

### Populated zones

These counts are per visit. Each row matched across three visits with
a populated cache and three separate starts with an empty cache. The
actor count includes the guides. The Convorteum was a separate test of
crowded scenes.

| Zone | Map | Spawn rows | Actors | Guides | Visible doors | Hidden doors |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Befallen | befallen | 133 | 133 | 1 | 26 | 5 |
| Blackburrow | blackburrow | 120 | 120 | 1 | 12 | 0 |
| Crushbone | crushbone | 105 | 105 | 0 | 2 | 92 |
| East Freeport | freporte | 204 | 204 | 2 | 61 | 18 |
| Kaesora | kaesora | 114 | 114 | 0 | 16 | 0 |
| Rivervale | rivervale | 148 | 147 | 0 | 22 | 1 |
| South Qeynos | qeynos | 200 | 199 | 9 | 57 | 13 |
| The Estate of Unrest | unrest | 123 | 123 | 1 | 18 | 0 |
| The Field of Bone | fieldofbone | 386 | 368 | 2 | 1 | 2 |
| The Great Divide | greatdivide | 557 | 556 | 10 | 5 | 24 |
| The Greater Faydark | gfaydark | 416 | 415 | 2 | 79 | 23 |
| The Iceclad Ocean | iceclad | 219 | 219 | 9 | 39 | 2 |
| **Total** | | **2,725** | **2,703** | **37** | **338** | **180** |

## Screenshots

| Case | Before | After |
| --- | --- | --- |
| Animated Armor, default body | ![Black silhouette](images/sage/armor-before.png) | ![Textured black and gold armor](images/sage/armor-after.png) |
| Erud’s Crossing, X 2600, Y 310, Z 1100, Static Objects on | ![Seabed visible with no ocean](images/sage/erudsxing-before.jpg) | ![Animated water around the island](images/sage/erudsxing-after.png) |
| View → Pick terrain, same point on the island | ![Rock fills the whole frame](images/sage/terrain-before.jpg) | ![Crater, pier and sea on the first jump](images/sage/terrain-after.jpg) |
| Befallen, NPC Glow enabled | ![Close-up washed out by cyan glow](images/sage/dwarf-glow-before.jpg) | ![Face, beard and clothing visible with glow still enabled](images/sage/dwarf-glow-after.jpg) |
| Shissar, Face focus during idle | ![Head outside the frame](images/sage/shissar-before.png) | ![Camera following the head](images/sage/shissar-after.png) |
| Great Divide, spawn #22737, before and after the size correction | ![Oversized shardwurm seen from outside the cave](images/sage/wurm-before.jpg) | ![Native-size shardwurm framed from inside the cave](images/sage/wurm-after.jpg) |
| Teleport to a cauldron scaled to 180% | ![The rim and handle are outside the viewport](images/sage/teleport-before.jpg) | ![The entire cauldron beside the open drawer](images/sage/teleport-after.jpg) |
| Kaesora, preview spawn #4110 | ![The zone's gold-clad Iksar NPC replaced the selected model](images/sage/iksar-before.jpg) | ![The requested male Iksar with dark scales](images/sage/iksar-after.jpg) |

![The saved dwarf in Befallen with a new hairstyle and beard, the selection ring at floor level and the path visible](images/sage/npc-appearance.jpg)

## Entering a zone

The two buttons beside the zone chooser were clipped at 390 pixels wide
and disappeared at 320. About and Unlink now sit in the header. A short
landscape window can scroll the chooser. I opened About, tabbed to the
project links and cancelled Unlink without changing the current client.
The duplicate repository link with a YouTube icon is gone.

| 390 × 800 before | 390 × 800 after |
| --- | --- |
| <img src="images/sage/chooser-before.png" alt="Only the edges of the two buttons are visible" width="240"> | <img src="images/sage/chooser-after.png" alt="About and Unlink beside the title, above the zone field" width="240"> |

I delayed the zone list by 23.5 seconds, typed `befallen` and pressed
Enter. Previously the editor treated it as a custom file without a zone
ID. It now waits for the list and opens Befallen with ID 36. The three
fixture spawns appeared and Befallen was available in Recents. Editing
the text, pressing Escape or tabbing away cancels a pending choice.
Switching the expansion filter to Kunark cleared both the selected zone
and its displayed name.

During a concurrent rebuild an Edge test could type a zone name but had
no options to choose from. The preview was serving an alternate build
while reading its catalog from the main build directory. The preview now
uses one catalog for the API and launch links. A test removes the compiled
catalog between sessions to check the source fallback.

Opening Toxxulia Forest from a directory containing only client archives
used to convert 57 global character archives before the first view. One
Chrome run took about three minutes. The shared browser went blank during
that step. The editor now imports shared scenery separately and loads
global characters as needed. The full importer retains its own completion
marker. The map opened within nine seconds in the shared browser. All
twelve populated zones in a separate run also passed from an empty cache.
Load times vary with hardware, client files and population.

I repeated the check with three NPCs in Befallen. Loading spawns still
started a second bulk import, even after the terrain was ready. With the
same client archives and an empty cache, the editor now produces 73 GLBs
and 924 textures on first entry. All three NPCs loaded with their own
models. Before the change, that folder held 310 GLBs and 7,950 textures
after entry, including seven textures supplied for the file stress test.

Kaesora ships its own Iksar NPC (`ICN`, race 139). Opening the zone first
could make that model appear on a player-race Iksar (race 128). The editor
now checks the requested race and gender before using a cached alternative.
In the preview, open **Spawns**, edit #4110, choose **Edit NPC**, set
**Female** and save. The male model (`IKM`) should change to `IKF`. I checked
that the change survived a reload and that the male in Iceclad still used
`IKM`. Race 139 still uses `ICN`.

The six preview zones also used to share a door from Befallen. I opened
each zone with a fresh preview cache. All six now show their own door and
three actors. This change only affects the sample data. In a separate
populated Iceclad run, all 219 actors and 39 visible doors loaded. The two
invisible door records correctly had no visible mesh.

An older character cache could also pause a zone switch while the editor
read textures and built meshes it was about to discard. The renderer now
checks the model metadata first. If the source archive is missing, it keeps
the existing model usable. In one Befallen trace, the three stale character
files required 87 fewer requests. The archive scan now yields according
to elapsed work. In two shared browser traces, the gap between reading the
dwarf model and opening its source archive fell from 44 seconds to 48 ms.

To check recovery, remove the primary map from a **disposable** fixture
but leave its character archive in place. The editor used to convert
the characters, report missing generated geometry and ignore the restored
map on Retry. It now names the expected archive. I restored `tox.s3d`,
clicked Retry and picked terrain in the same tab. The test covers both
the directory listing and the editor's cached file list.

On a slow switch from Befallen to The Arena, the loading dialog could
still show “Loading Spawns” or the previous zone name. A test holds the
second map read open and checks that the dialog names the current map.

### Incomplete files and interrupted conversions

One run failed while opening The Convorteum with an out-of-bounds
`DataView` read. Twelve more cold conversions and twelve cached reopens
passed with logging enabled. Removing one byte from a disposable copy of
`convorteum.zon` produced the same message when the reader reached the
last region. The first failure did not capture a browser stack, so its
cause remains unconfirmed. The test now includes that stack.

I found three repeatable failures while tracing the read.

| Reproduction in a disposable client | Previous behavior | Verified result |
| --- | --- | --- |
| Point a PFS directory entry past the last byte of a file. | The block scan never finished. | The reader rejects the archive before publishing any entries. |
| Truncate `tox.s3d` or `convorteum.eqg` to its header. Restore the EQG with its layout missing, then with a short layout. | The viewer could show a binary parser error or try to export scenery as character models. | The viewer names the affected file. Replacing it and clicking Retry loads pickable terrain in the same tab. |
| Keep the current cache metadata but truncate `eqsage/zones/tox.glb` to 12 bytes. | Babylon failed to open the blob. | Sage rebuilds the terrain from `tox.s3d`. Reopening the repaired zone reads the GLB once and skips the archive. |

I checked all 2,140 S3D and EQG containers in the local client. Their
278,349 entries matched the directory counts. I decompressed 53,544
zone, mesh, world and animation files and parsed all 254 embedded and
external zone layouts. The binary layouts contained 223,324 placements.

### Optional music files

Opening Erud’s Crossing with its two sound files but no `mp3index.txt`
stopped both the ocean and camera tests before the island appeared.
The decoder now uses an empty list when the index is absent. I picked
the terrain and checked the converted references to `erudsxing.xmi` and
`ocean.wav`. In `hohonorb`, adding the index restored two MP3 references.
Both conversions kept the same 52 local effects and 7,480 terrain triangles.

### Switching clients

Opening the directory chooser with an old or missing `version.json` could
delete six cache directories before the user started a conversion.
Spire now keeps the files and refreshes assets individually. Returning to
the directory chooser unlinks the old path. A rejected file drop leaves the selected
directory alone, and browser Back respects a newer selection.

To check a slow conversion, I held the first client's read of
`global_obj.s3d` open, returned to the chooser and opened a second client.
Releasing the first read sent nine writes to the second client's isolated
preview. Both previews used disposable storage. Each conversion now keeps
its original destination and stops writing when that client is no longer
active. The test checks both textures and metadata after the second client
is ready.

### Loading from a local client

Opening Befallen through Spire's Go file handlers failed on `rock.png`.
The PNG was intact. The browser tried to find it relative to a temporary
blob URL. The preview server had embedded the images itself, which hid
the failure. Both servers now return the original GLB. The viewer resolves
the images and stores each one once in the buffer it passes to Babylon.
The regression check reopens a zone file after replacing and removing a
texture and verifies the bytes for all four references to that image.

The shared browser could also go blank during successive large cache
writes. The bridge now sends large models and animation files as binary
blobs and reuses the upload on retry. The converter reads known animation
donors directly from the client archive, avoiding a redundant JSON file
that could exceed 70 MB for one rig. The browser completed Befallen,
The Arena, Kaesora, Iceclad and a return to Befallen using the Go handlers.
An offset binary slice and a large UTF-8 string both survived a write and
read unchanged.

In a cold conversion of The Convorteum, all 578 cache writes returned
HTTP 200. The browser still reported 578 cancellations on navigation
because the bridge left each acknowledgement unread. The bridge now
finishes write and delete responses before releasing a transfer slot.
The same trace recorded 578 completed writes and no cancellations.

I checked one active renderer and one canvas at each of 20 stops over two
rounds through the Go bridge. The preview also completed 40 stops in Chrome
and 30 in Chromium, including camera moves and settings reloads. A separate
run completed 30 rapid zone changes.

## Zone overview

Befallen occupied 497 of 1,280 horizontal pixels. Its rooms run diagonally,
so fitting a box around the entire zone reserved space for empty corners.
The overview now fits the visible terrain vertices and the bounds of placed
scenery. The map spans 1,024 pixels at the same resolution. At 390 × 844 it
uses 274 pixels between the tool rail and right edge.

| Befallen at 1280 × 720 before | After |
| --- | --- |
| ![Small dungeon in the center of the viewport](images/sage/overview-before.jpg) | ![Rooms and corridors fill the space between the tools and compass](images/sage/overview-after.jpg) |

I clicked a room using Pick terrain, then used Previous view to return to
the same overview coordinates. Resizing while in the overview refits it.
Resizing after a manual camera move preserves the camera. The browser test
projects the dungeon wall and island ridge to the screen before clicking.
A fixed screen position can fall between rooms when the framing changes.

I checked the overview in 15 zones at 1280 × 720, 900 × 800, 390 × 844
and 1366 × 560. All 60 views kept the projected terrain and object bounds
inside the space reserved for the map, including the high platforms in
The Convorteum and the scenery in Old Commonlands.

With Static Objects enabled in Theater of Blood, a second bell tower roof
more than 16,000 units below the terrain pushed the island to the top
of the screen. The overview now ignores props that lie entirely below
the terrain by more than its diagonal length. All 564 props remain in
the scene. The terrain spans 1,024 pixels in a 1,280-pixel window.

| After restoring the terrain | After correcting the overview |
| --- | --- |
| ![The island occupies the top of the screen](images/sage/theater-before.jpg) | ![The island and its towers fill the space beside the tools](images/sage/theater-after.jpg) |

## Edit from the scene

Right-click an NPC or its name to edit it. Right-click a walkable surface
to place content there. A right drag still turns the camera. In Play Mode,
opening a tool pauses the player and door timers. While a panel is open,
right-drag to turn, middle-drag to pan or scroll toward a detail. Use
**WASD** to fly around a placement and **Q** or **E** to change height.
Closing the panel returns you to the same position and facing, even if
you inspected a distant record.
**Saving changes writes to the connected database in either mode.**

On compact screens the scene and tools sit side by side in windows at
least 480 pixels wide with an aspect ratio of 6:5 or wider. Otherwise,
the tools sit below the scene. The camera uses the visible canvas for
picking and framing. Closing the tool restores the full view. If a panel
fails to load, use **Close** to resume the scene. **Reload Spire** checks
for unfinished edits before refreshing.

| Action | How to use it |
| --- | --- |
| Find content | Press **Ctrl+K** or use the magnifying glass. Search by name or ID and filter by type. Results are ordered by distance from where you opened the search. |
| Inspect a result | Use the crosshair or press Enter to frame the first match. Click a row or map pin to edit it. Pins can reveal triggers, exits and objects behind walls. |
| Find empty spawns | Filter by **Unassigned spawns**. Choose **Assign NPC**, search by name or ID, then select an NPC to preview it. **Repair entries** opens a group with missing NPCs. A missing group is identified by ID. |
| Target in Play | Left-click an NPC or press **F8** to cycle through nearby visible NPCs. Click the target name for actions or the X to clear it. |
| Place content | Use **Place content** and pick a point, or right-click the floor first. Choose an NPC, door, ground item, object, trap or zone point. |
| Create an NPC | Choose **Place NPC → New from template**, search for a starting model and type a name. Check the nameplate and facing, then choose **Create & place**. |
| Place another NPC | Search for an existing NPC by name or ID. Enable **Repeat** to reuse that NPC at several points. Each **Place** saves one spawn. |
| Move a spawn | Choose **Move & turn**. Click or drag on the floor, then adjust the heading or use **Face me**. The gold arrow shows the facing. If saving fails, the preview stays open for **Retry move** or **Cancel**. |
| Duplicate | Choose **Duplicate** or press **Ctrl+D** with a spawn selected. Click the destination, review the model and select **Place**. |
| Undo a draft | Use **Ctrl+Z** and **Ctrl+Shift+Z** or the arrow buttons in placement, appearance, range and roam tools. A drag counts as one change. Saved records are outside this history. |

**Copy group and chances** creates a separate group with the original entries
and moves its roam bounds with it. **Share group** links the points to the
same entries and group settings. **New group with one NPC** starts a single
entry at 100%. All three reuse NPC types and begin without a patrol grid.

**New NPC from template** creates a separate NPC type with its own ID.
The new type, spawn group and first spawn save together. Appearance and
stats can then change independently. Loot, merchant stock, spells and
faction still reference the template's lists. **Repeat** places more
instances of the new type, each with its own group. The template's name
and appearance stay unchanged.

**Assign NPC** fills an existing empty group. Every spawn that uses the
group gets the new entry. When the lookup finds multiple spawn points, the header
shows their count. If the count is unavailable, you can still assign the
group. **Assign to entire group** applies to every member at save time,
including points added since you opened the panel. In Toxxulia Forest
I previewed Poacher Shelli on sloping terrain, canceled five placements,
then saved one assignment and checked its group in a disposable database.

### NPC appearance and movement

- **Appearance** frames the character. Change race, gender, face, body,
  head or size. Turn the preview and use **Show original** to compare.
  Saving edits the NPC type everywhere it is used. The turn buttons only
  rotate the preview. Use **Move & turn** to change the spawn's heading.
- **Aggro & assist** draws two colored rings and a small overhead map.
  Select the crosshair beside a range, then click the ground to measure
  from the NPC. Hover over a nearby dot on the map to see the NPC
  currently previewed at that spawn point.
- **Spawn settings → Roam area** lets you draw opposite corners of a
  rectangle. The bounds and distance belong to the spawn group.
- **Patrol** edits the assigned grid. Waypoint operations save as you go.
  With two distinct points, choose **Walk waypoints** to preview the
  route. Pause, scrub, change speed or skip pauses. The preview uses a
  temporary actor and never moves the stored spawn. Timing is approximate.
  Random paths run in waypoint order so you can check every segment.

### Loot and merchant stock

Open **Loot** on an NPC or **Merchant stock** on a merchant. Filter the
list or search the item database by name or ID. Loot shows item chance
separately from the containing drop's roll. Merchant items support minimum
level, faction, availability and alternate currency cost.

Hover an item in either mode to see its Spire item card. The same card
appears on a door's current key, item search results, ground items and
placed objects with an item selected. Use the arrow keys to inspect search
results without selecting one. Tab to the current key or inventory item
to inspect it, then press Tab again to reach **Remove key** or **Replace
item**. The card sits outside the picker or side panel when space allows.
In compact windows, equipment stats flow into shorter columns. The item
icon stays visible. The card leaves the current row and its buttons clear.

Use **Replace item** to swap in a different item while keeping its slot
or drop, filters and settings. A reference without a matching item record
appears as **Missing item** with the ID. Choose **Undo replacement** to
keep the original, or **Replace** to save the swap.

**This NPC** applies to the NPC type, including every spawn of that type.
When other NPCs, loot tables or global rules share data, it copies the
affected list or drop before editing. The other option edits the shared
data explicitly. Changes are transactional. If another editor changes the
list, its owners or the global loot rules, use **Reload** to inspect the
current contents before trying again. Existing stock is left out of search.
When adding loot, choosing a drop that already contains the item lets you
pick a different drop without losing your draft.

A loot table can refer to a deleted drop. The filter marks the missing
drop by ID and the item editor offers only valid destinations. In the
local Befallen data, Gynok Moltor's drop #2886 was missing. The other
two drops remained selectable. In the isolated test, adding loot also
preserved the old link.

Some existing drops have a chance above 100 or a zero multiplier.
Changing charges, equipment or the item keeps those values. New rolls
require a chance from 0 to 100 and a multiplier from 1 to 255.

In a disposable database I copied Befallen's spawn 7036, changed the
Damask Sash chance on NPC 36011 and verified the other nine NPCs kept
their original loot table. I repeated the test with a chance of 108.889
and a zero multiplier. Both survived a change from one charge to seven.
I also edited Alga Bruntbuckler's stock at
Butcherblock, added an item and removed it again. In East Freeport,
I replaced a missing item for Groflah Steadirt while keeping the
original list intact for 70 other NPC types. These checks used the
same HTTP handlers and table layouts as the local editor.

## Preview a spawn group

In the zone editor, click the gold chevron to the left of an NPC's name.
It appears when the spawn has multiple NPCs to preview. Choose an entry
by name, level and chance. The check mark follows the current model.
Escape dismisses the menu. Clicking the name or body still selects the NPC.
Previewing a member changes only that spawn on screen. It leaves the group,
its chances and other spawns that share the group unchanged.

In Befallen, I switched a level 16 necro acolyte to a level 12 greater
skeleton without opening the Spawns panel. The cyan names have a dark
outline and scale with camera distance to stay readable. Nearby names
can move up to two rows to reduce overlap.

### Missing doors in a cached zone

A complete terrain cache can still lack models used only by database doors.
In a partial cache, one visible door in Crushbone, 13 in Kaesora and 15
in Iceclad were missing. Sage now checks the zone’s S3D object archives
for the missing models and their textures before placing any doors.
All 57 visible placements in those three zones loaded with their textures.

To repeat the Iceclad check, the browser test removes two rock models
and their snow texture from an isolated cache. It verifies that Sage reads
the secondary object archive once, leaves the terrain and the third model
alone, and reuses the repaired files on the next visit. A second test
interrupts two of four writes. The other two still finish, and only the
failed actors are retried from the fallback archive.

Butcherblock stores its ship in `butcher_chr.s3d`. High Keep, the Plane of
Tranquility and the Plane of Earth use some actors from other zones. Sage
looks for exact matches after checking local objects and imports only the
requested actors and their textures. The populated checks recovered the
ship, two notice boards, 75 placements in Tranquility and two in Earth.
The dungeon check also loads both Rujarkian gate leaves and the exit
without importing the neighboring zone.

For a switch with a collision hull, toggle **Collision Boundaries** in
**Settings**. Only the wireframe should come and go. The visible switch
stays selectable, and removing the door releases the wireframe. **Focus**
frames the visible switch even if the hull extends well beyond it.
When a hinged door opens, collision faces move with it. Cancelling an
unsaved placement leaves the path clear, including when the model uses
several collision materials.

When the client lacks an exact model, use **Ctrl+K** to find the door by
ID. The Doors panel marks the saved location with a small diamond. I
opened the key picker on all 13 unmatched placements across Acrylia,
the Arena, the Plane of Mischief, North Ro, Oasis and South Ro. The five
Mischief records use `0` as their model name. The preview now preserves
numeric names as text, including leading zeros.

### Breakable props

In the Sunken Library, selecting the five wooden boxes and three clay
vases should leave them intact. Each has break animations and a stationary
pose. The scene releases the instance clips after applying the pose and
keeps the originals available for model review. The regression test also
checks that a skeleton without a successfully applied pose still fails.

## Door keys

Right-click a visible door in the editor or Play Mode. You can also use
the key button in the Doors panel. The picker shows the required item
and its ID. Search by item name or ID to replace it, or use **Remove key**
to clear the requirement. Removing a key clears **No Key Ring** and keeps
the lockpick skill. Cancel or press Escape to discard a change.

**Save door** writes the changed fields to the database, even in Play Mode.
The player and door timers pause while the picker is open. Right-dragging
still turns the camera. Left-clicking a hinged door in Play Mode previews
its movement regardless of the saved key.

## Play Mode

Close any open editor panel. Select **Play** below the compass to start at
the zone safe point from the overview, or on the floor below the camera
after flying closer. To choose a spot, right-click the ground and select
**Play here**, drag the gold figure onto the map, or click the figure and
then click the floor. A red figure marks an invalid surface. Play waits
for any pending door saves and water regions before placing the player.
Escape cancels a drop or a pending start.

| Control | Action |
| --- | --- |
| W A S D or arrow keys | Walk and strafe |
| Hold Shift | Run |
| Space | Jump from the ground |
| Left-click an NPC or press F8 | Target a nearby NPC |
| Right-click an NPC, door or floor | Open editing actions |
| Ctrl+K | Find content in the current zone |
| Click a nearby door or face it and press F | Open or close a hinged door |
| Swim forward while looking up or down | Change depth |
| Q / E | Dive / rise |
| Hold Space underwater | Return to the surface |
| Press Space at the surface | Jump onto a bank |
| Hold right mouse and move | Turn and look up or down |
| Wheel or Switch camera | Zoom between first and third person |
| R or Restart | Return to the starting spot |
| Escape or Exit Play | Restore the editor camera |

The compass shows the coordinates of the player's feet, even when swimming
above the floor. On narrow screens it moves to the lower right. Third person
uses the local client's human male model. You can move in first person
while the model loads or if it is unavailable.

In Befallen, I opened a door, walked through and exited Play Mode.
Door collision follows the moving leaf. Restart and exit restore the
original door positions. Only hinged types 0 and 6 move. The preview
doesn't simulate locks, triggers or teleports.

At the Butcherblock docks, I dropped the figure onto the ocean, swam
forward, dived and resurfaced. Deep water supports swimming and treading.
The underwater tint follows the camera. Shallow water lets you walk.
Water detection uses horizontal water surfaces and available water regions.

This is a local walkthrough. It uses scene geometry for floors, stairs,
walls and headroom. It doesn't simulate drowning or NPC encounters.
Walking through a zone creates no records and sends no movement to a server.

## Scene layers

| Reproduce | What went wrong | Expected result after the fix |
| --- | --- | --- |
| Fly over Erud’s Crossing. Toggle Water and Effects, then Disable Animations. | The importer removed the ocean along with non-solid geometry. | The ocean covers the seabed. Animation can pause without hiding the surface. Placement still reaches the same terrain. |
| Frame the island, toggle Static Objects and apply the change. Try Previous view. | The rebuild dropped the camera back at the overview and erased the return position. | The close-up stays at the same coordinates. Previous view fits the new scene bounds. Changing zones clears the history. |
| Toggle Collision Boundaries while editing. | A scene reload was necessary and the imported geometry could still be invisible. | Amber wireframes appear immediately. They do not change the camera, placement or export. |
| Convert a zone with Show Regions off and switch it on later. | The region list stayed empty. | The editor reads the region data on demand. Erud’s Crossing shows 87 volumes. A late result cannot replace a different zone. |
| Turn on NPC Glow and focus a nearby spawn. | A full-strength outline filled the model with cyan. | Glow fades near the camera. The face, hair and clothing remain readable, and distant NPCs are still highlighted. |
| Open Plane of Knowledge from the client archives. | Two book props logged invalid header errors. | The reader accepts both EQGP and count-only lighting files, reading only complete colors. |

I measured the first region build in Iceclad. Checking all pairs of boxes
took 5.09 seconds. Sorting along one axis and comparing nearby candidates
took 177 ms in a repeat run on the same machine. The serialized results
matched byte for byte. In this browser, instancing drew the same 3,444 boxes
in one draw call. These timings are local measurements.

I checked 52,745 lighting files in the client archives. Of these, 25,518
had an EQGP header and the expected size, 27,171 held just a count and
colors, and 56 had inconsistent lengths. The reader returned 38,720,531
complete colors matching the source bytes. This check covers decoding.
It does not establish visual parity with the in-game lighting engine.

## Terrain and placed objects

Open The Convorteum and turn on Static Objects. The tower should fit in the
overview together with its base. Previously, six used materials were mixed
with 6,860 unused ones. Resolving repeated images could expand the zone to
2,272,031,184 bytes and fail during loading. Reusing image data brought the
older file down to 43 MB in memory. A fresh terrain GLB is 4.6 MB before
external textures. Reopening it in the browser did not reread the archive.

In tiled zones, entire groups of scenery disappeared, some tilted pieces
rotated around the wrong point and a flat green surface replaced beaches
and paths. The importer now reads complete group names and uses the
[server map transforms](https://github.com/EQEmu/EQEmu/blob/master/zone/map.cpp#L635-L789).
Terrain uses the dominant local texture on each quad. Water sheets use
the client color, bounds and level. These are approximations of the
client's blending and water shaders.

| Intermediate conversion | Before | After |
| --- | --- | --- |
| Blacksail Folly, Static Objects on | ![The island and seabed share a grass texture](images/sage/blacksail-before.jpg) | ![The beach, island and ocean are distinct](images/sage/blacksail-after.jpg) |
| Imp after opening 19 zones | ![Collapsed imp with only its death track](images/sage/imp-before.jpg) | ![Imp upright with its wings extended](images/sage/imp-after.jpg) |
| The Convorteum, spawn #136337 | ![The collar covers Grif’s beard](images/sage/grif-before.jpg) | ![Grif’s beard is visible above the collar](images/sage/grif-after.jpg) |
| Coldain male, Body 1 | ![The default outfit remained selected](images/sage/coldain-before.jpg) | ![The selected horned helm and green plate armor](images/sage/coldain-after.jpg) |

I compared 100,979 groups containing 124,663 placements in 50 tiled zones
with the local server maps. The conversion recovered 23,930 placements.
The final positions, rotations, scales and model names matched the map
records within 0.001 units. In the browser I also checked 5,950 transformed
vertices in seven zones against the server calculations. All were within
0.001 units. Four placement names had no matching MOD file in any of the
1,068 local EQG archives. They were `awt_watervolume` in Oceangreen Hills,
`apv_` in Old Dranik, `default` in Old Field of Bone and `apk_10` in
Shard’s Landing. I left these and missing group references unresolved
because the files do not establish what to draw there.

The same 50 zones contained 20,835 terrain openings and 13,965 water
rectangles. Replacing 8,474 unpainted, unbroken flat tiles with two
triangles each cut the total from 31,197,370 to 26,377,198 triangles.
Every index was in range. Old Commonlands loaded all 3,791 placements,
including 3,690 instances. With the same five terrain picks, measured
draw calls fell from 9,629 to 218 per frame on that overview. The rain
barrier only appeared with Collision Boundaries enabled.

### Tiled zones without a version number

Open Arcstone, The Devastation, The Elddar Forest, North Ro, South Ro
or Theater of Blood from the local EQG files. All six reported a loaded
zone, but their GLBs had zero triangles. The placement comparison above
read the terrain directly. The editor skipped that reader when the
`EQTZP` header omitted the optional `VERSION` line. It now recognizes
the format and rebuilds a previously cached empty scene on reopen.

| North Ro before | After |
| --- | --- |
| ![A loaded editor with an empty viewport](images/sage/northro-before.jpg) | ![The desert, coast and 2,063 props](images/sage/northro-after.jpg) |

With Static Objects on, the six zones rendered 7,114,234 terrain triangles
and 5,926 props. All terrain textures loaded. Twelve additional placements
in The Elddar Forest contained only collision faces. I checked the exported
indices and projected the terrain at 1280 × 800, 900 × 600, 390 × 844 and
320 × 720. All 24 views kept the terrain clear of the controls.

### Layers sharing a terrain texture

Two layers with different UV scales can add vertices to the same mesh.
Alternating them in a checkerboard near the 16-bit index limit produced
indices that wrapped back to the start of the mesh. The exporter now
checks room for all four corners before appending each quad.

I checked all 52 tiled archives, including two outside the server map
comparison. None reproduced the overflow. The new split preserved all
28,104,342 triangles. Only Icefall split at a different point, and
expanding its indices produced identical positions and UVs.

### Teleporting to a door

In East Freeport, choose Doors, select #33 · DOOR1 (5883) and click
Teleport. The camera stopped at the first angle with a clear line to the
center. From inside the building, the door extended beyond the top and
bottom of the screen. The same button now finds room to frame it outside.

| Before | After |
| --- | --- |
| ![Close view of the middle of East Freeport door 5883](images/sage/teleport-before.png) | ![Complete door and threshold beside the unchanged coordinates](images/sage/teleport-after.png) |

I found 43 of the 338 visible door records extended outside the usable
area at 1280 × 800. Of those, 31 were in Iceclad, where many door records
represent rocks. Some centers are underground or beneath the water.
The camera now checks the visible surface from several angles before
moving closer. It can look over an obstruction or stay underwater to
view a submerged rock.

I repeated Teleport for each of the 338 visible door records at 1280 × 800,
1366 × 560, 900 × 800 and 390 × 844. In each view I projected the vertices
and compared three frames with the selected model hidden only in the
middle frame. This catches a model that fits on screen but sits behind a
wall. All 1,352 views showed the model. The smallest measured margin
between a projected vertex and the controls or canvas edge was four
pixels. The smallest visible model changed 816 pixels.

The first pass still left part of the 180% cauldron behind a dungeon
corner in the Befallen fixture at 390 × 800. When every distant angle
leaves an obstruction, the camera now tries a closer view.

| First pass | After adjusting the camera |
| --- | --- |
| <img src="images/sage/corner-first.png" alt="The right wall hides half the cauldron" width="240"> | <img src="images/sage/corner-after.png" alt="The handle and both sides of the cauldron are visible" width="240"> |

Setting Heading to 64 (45°) and clicking Teleport again brought the wall
back. Turning a round model enlarged its bounding box, so the camera
backed up too far. The closer view now uses the scaled model dimensions
and checks angles five degrees apart to find a gap.

| After turning the model | After correcting the fit |
| --- | --- |
| <img src="images/sage/rotated-before.png" alt="The corner hides the rotated cauldron" width="240"> | <img src="images/sage/rotated-after.png" alt="Both sides are clear at the same heading and size" width="240"> |

I tested 32 headings at 100%, 150%, 180% and 200% scale. On the first
three window sizes, the wall blocked the model in 121 of 384 views.
I repeated the check across eight sizes from 320 × 800 to 1280 × 720.
In all 1,024 views, every projected vertex fit and eleven rays across
the middle hit the cauldron before the wall.

That close approach cropped tall objects in other zones, including
Iceclad rock #8058. Testing the rock alone missed the problem because
the camera could use an angle normally blocked by three neighboring
rocks. The regression test includes those neighbors. It checks the
center and upper surface of the selected object as well as the screen
edges. This also caught a blocked view of the top of Crushbone door
#305. Tall objects keep the extra vertical clearance.

### Identifying the selected door

In The Iceclad Ocean, I opened Doors, typed `8058`, selected rock #51
and clicked Teleport. With NPC Glow off, the rock looked like its
neighbors. Turning glow on made the rock shine through the water and
washed out the ice texture.

The selected door now has a light gold tint on its visible surface.
It leaves the shared material and surrounding rocks alone. I closed
Doors to clear the selection, toggled NPC Glow and reopened the panel.
The same rock was marked each time in WebGL and WebGPU.

| Before, NPC Glow off | Before, NPC Glow on | After, either setting |
| --- | --- | --- |
| ![No selection indicator on the ice](images/sage/iceclad-selection-off.png) | ![Glowing white rock visible through the water](images/sage/iceclad-selection-glow.png) | ![Tinted ice with texture and foreground still visible](images/sage/iceclad-selection-after.png) |

### Crowded scenes

In The Convorteum with 712 spawns and 937 props, the overview was
advancing 149,931 animation tracks, even when an NPC was offscreen or
smaller than two pixels high. I measured the same view in Chromium with
SwiftShader at 1280 × 800. The frame times are the medians of five frames
and the Settings time includes locating and clicking the button.

| Observation | Before | After |
| --- | ---: | ---: |
| Draw calls per frame | 5,411 | 640 |
| Time per frame | 860 ms | 115 ms |
| Time to open Settings | 20.2 s | 1.7 s |

The editor now pauses offscreen actors and those too small to see. The
models stay loaded. Approaching a spawn or selecting it from the list
resumes its animation. Focusing Grif ran 273 tracks with a median frame
time of 38 ms. These measurements describe a software renderer on this
machine. The wide view still runs slowly.

The closer overview described above brings more actors into view. In
Chrome with WebGL on the RTX 4070 SUPER, Babylon rendered 719 draw calls
per frame in that view and 24 when focused on Grif. The old WebGL timer
waited an extra 16 ms after each completed frame. In a 90-frame comparison,
the median for the close view went from 34.1 ms to 17.7 ms with Babylon's
render loop, then back to 34.2 ms after restoring the timer. The editor now
uses Babylon's loop for both WebGL and WebGPU. Other tests were running on
the same machine during this comparison.

With the other test browsers closed, I measured 120 frames per view in
Chrome on the same GPU. At this point the overview took a median of 41.6 ms per
frame with 12,930 animation tracks running. The close view took 16.6 ms
with 273 tracks running. The 95th percentile was 44.2 ms for the overview
and 18.1 ms for the close view.

Babylon was still checking materials and computing transforms for 7,178
meshes before discarding the offscreen actors. Moving that decision ahead
of those checks left 1,854 candidates, the same 1,141 active meshes and
the same 719 draw calls. I alternated the two approaches in one browser
while other tests were running. Across 120 frames per sample, median
time evaluating meshes was 23.7–29.1 ms before the change and 14.7–16.2 ms
after it. The focused view retained all 21 active meshes and 24 draw calls.
I also selected Grif from the list, clicked Warret Darklight behind him
in the scene and checked that Focus switched to Warret.

I repeated the 120-frame measurement three times on the release build
with the other test browsers closed. The overview took a median of
30.0 ms per frame in all three runs, down from 41.6 ms. The 95th
percentile ranged from 31.7 to 31.9 ms. Focusing on Grif took a median
of 16.6–16.7 ms per frame. All three runs kept the original actor,
triangle, draw call and running animation counts in each view.

With the faster loop, saving an Iksar appearance in Kaesora exposed a
separate delay. On software WebGL, five consecutive checks timed out while
the old body remained on screen. A longer trace showed the save succeeded
and the new body replaced the old one after 44.7 seconds. Rendering the old
scene less often during the swap reduced that delay to 7.7 and 6.6 seconds
in two experiments.

On a slower software renderer the old scene could still take more than
100 ms to draw after the render call returned. That left little time for
215 new textures. The editor now starts the 100 ms pause on the next
animation tick. It keeps drawing periodically during the swap and resumes
full speed as soon as the model is ready. Both cold-cache reruns met the
original 30-second limit for the new model to appear.

Returning to the main menu took 98.2 seconds. Most of that time went
into looking for running animations as each bone was removed. Stopping
the tracks together before disposing of the scene brought the same exit
down to 3.5 seconds in two runs.

I also profiled two warm visits with the same actors and camera. Reading
bind vertices and their weights once per animation check reduced time
in pose validation from about 20.1 to 6.9 seconds. Total entry time fell
from 78 to 50 seconds in those runs. Cold conversion takes longer. All
712 actors kept the same motion decisions, with floor contact, nameplate
anchors and measured dimensions matching within 0.001 world units.

Selecting Grif Iceblock from the spawn list shows his Coldain outfit
and opens his spawn controls.

![Grif Iceblock selected in The Convorteum](images/sage/convorteum-editor.png)

### Selection rings

Click Warret Darklight behind Grif, then choose Focus spawn. The camera
framed the gnome but cut off the bottom of his ring. Pulling back would
make small characters harder to inspect. Instead, the editor now fits the
ring to the available space, preserving the ground slope and camera distance.

| Before | After |
| --- | --- |
| ![Warret’s selection ring continues past the bottom edge](images/sage/warret-before.png) | ![The ring fits below Warret without changing the camera position](images/sage/warret-after.png) |

I projected the ring vertices for 82 selections in Befallen, Kaesora,
Great Divide, Iceclad and The Convorteum. In the original four window
sizes, 56 of 328 views clipped the ring, by up to 58 pixels. At 320 × 800
the first fix left just 1.4 pixels of clearance after resizing. Refreshing
the camera projection before fitting the ring fixed the last case. The
repeat covered all 410 views at 1280 × 800, 768 × 1024, 390 × 844,
1280 × 560 and 320 × 800. The smallest clearance rounded to eight pixels.

### Missing character archives

I opened The Convorteum with only its map and layout in a disposable
client. All 712 spawn rows were present, but selecting Grif Iceblock
from the list focused on an empty patch of ground. There was nothing
to click in the scene. Each missing actor now has a selectable pin.
The editor reports the missing model when selected and counts the pins
separately from loaded actors.

| Before | With the character archive missing | After restoring the archive and choosing Reload |
| --- | --- | --- |
| ![Empty selection ring clipped by the bottom of the window](images/sage/missing-spawn-before.png) | ![A gold question mark pin for spawn 136337](images/sage/missing-spawn-after.png) | ![Grif Iceblock in place of the pin at the same coordinates](images/sage/missing-spawn-restored.png) |

Reload used to reuse the old directory listing. After I added `cdm.eqg`
and pressed Reload in the same tab, Grif appeared and the other 711
pins remained. In a separate Befallen test I picked a pin, moved it,
checked the saved coordinates and deleted the spawn. Restoring the
character archives and pressing Reload replaced both remaining pins
with their models.

## Leaving and returning to Spire

Starting on Home, I opened Sage, selected Befallen and edited its Long
Name. Browser Back used to bypass the editor's discard check. Dismissing
the first prompt with Escape could also leave the next Back request stuck.

![Browser Back asks whether to discard a draft change to Befallen](images/sage/back-confirm.png)

- Escape, a click outside the prompt or Keep editing preserves the draft.
  A second Back followed by Discard returns to Home. Forward opens Sage
  again with the saved name. Spawn rules and group entries have the same
  protection.
- I changed Door X for DOOR1 from 39 to 42 and pressed Back with the field
  still focused. Reopening Befallen showed 42. I restored it to 39. A
  delayed spawn save keeps the editor open until it finishes. If the
  request fails, the editor stays on the current scene.
- After leaving Sage, Home used to keep the editor's font, full zoom and
  scroll lock. At 1280 × 800 the font and 80% zoom now match the initial
  page. Scrolling moved the page by 700 pixels on the return visit.
- A second check caught a delayed jump to the top. The wheel moved Home
  down 420 pixels, then the router reset it about 250 ms later. Back now
  honors the first scroll and still restores a saved position if the user
  has not moved. I repeated both cases five times, waiting past the
  router's 400 ms delay on each visit. In the interactive browser I also
  confirmed Back restored the previous 420-pixel offset, then repeated
  the trip and scrolled immediately. The page stayed at 720 pixels.
- A rejected client path opens the directory picker and keeps the stored
  preference. If an earlier visit finishes checking its directory after
  a new visit, the newer selection wins.

## Editing in Befallen

| Reproduce | What went wrong | Expected result after the fix |
| --- | --- | --- |
| Select a grounded NPC. Edit its respawn timer one digit at a time, then change heading. | The NPC rose into the ceiling. Each keystroke could reset the root to database Z and accumulate another floor offset. | Only XYZ changes move the root. Facing, timer edits and rejected moves preserve floor contact. |
| Select a rat or a guard near a wall. Use Focus spawn as soon as it appears. | The camera sometimes landed behind a wall, behind a second NPC or below the actor. | The editor settles the initial pose before framing it and checks alternative viewing angles for obstacles. |
| Edit a dwarf's gender, hair, beard and colors. Save, change facing, then reopen the zone. | Hair and beard edits had no visible effect. Rebuilding the actor could move the ring to waist height. | The chosen parts follow the skeleton and keep separate colors on each NPC. The ring stays on the floor and the waypoint handle inside the actor stays selectable. |
| Open a spawn whose grid has been deleted. In the test data, Kaesora spawn #16569 still pointed to grid #10. | Retry was the only available action. The parent grid was missing but 434 waypoint rows remained. | A confirmed missing grid can be detached from this spawn after confirmation. The orphaned waypoints are untouched. Network errors, missing routes and failed revision checks leave Detach disabled. |
| Pick the floor near Z zero for a spawn, waypoint or zone safe point. | A tiny floating-point residual displayed as a misleading leading digit. Longer values overflowed the fields. | Coordinates show up to three decimals. Hover shows the original value. Focusing and leaving a field without typing preserves the exact number. |
| Move, rotate or scale a door or object. Use Escape, then repeat and accept. | Starting a transform flooded the surrounding floor and walls with light. | Existing room lighting stays stable. Escape restores the original transform. |
| Start a door transform on a touch screen. | Without a keyboard there was no way to scale or accept the edit. | The header offers Move, Rotate, Scale, Cancel and Save. For objects the transform applies to the draft. |
| Switch tools and immediately drag. Resize, then tap Save. | The browser sometimes omitted the click after a tap. The previous tool stayed active, or Save did nothing. | A tap released on the same button takes effect once. Sliding off Save preserves the draft without sending a request. |
| Use Teleport on DOOR1 and on a cauldron scaled to 180%. | A fixed offset aimed at the hinge or the base of the model. A large object filled the screen. | Teleport frames the actual model bounds and allows for the width of the open drawer. Waypoints and area markers use the same obstacle checks. |
| Place a ground item, object, trap or zone point, then save. | The pale text on the pale action background was hard to read. | Primary buttons use dark text with at least 4.5 to 1 contrast. |
| Use View → Pick terrain in a dungeon, then try it on an island from the zone overview. | A wall could hide the selected spot. The first jump from an overview landed too close to see the surroundings. | The camera checks clear approaches on the clicked side of the surface. A distant jump shows the area. Pick again for a close view. |
| Use View to jump to the zone safe point near a wall or door. | The camera looked straight into the nearest surface. | The camera keeps a clear heading or looks toward more open space without changing the safe point. |
| Reopen a panel after a deployment removes its lazy-loaded bundle. | A failed panel could blank the entire editor. | The scene survives and the panel offers close and reload actions. |
| Watch the first few spawns arrive during archive conversion. | A dependency message could outlive that phase. An animated bar could still look full beside a count of one in three. | The phase, count, percentage and bar agree when the app reports progress. |
| Select either of two guards at one location, then move one away. | Overlapping day and night nameplates made one guard difficult to select. | Only overlapping labels are stacked. Both targets remain clickable and the stack updates as the scene changes. |
| Watch an Iksar cycle through its idle animation in Kaesora. | Its head rose into the label between sampled frames. | The label clears the highest pose in the loop. Repeated names share a texture and each actor has its own pick target. |
| Open the spawn list at 320 × 568. Edit a row, place a spawn or inspect a door. | The rail could cover Home and Reload. The drawer left almost no usable canvas. | The rail scrolls below the header. The list keeps both actions visible and the editor docks underneath the scene. |
| Focus the dwarf, then rotate the screen to 568 × 320 or 812 × 375. | The toolbar hid the first line of the name. On a narrow portrait screen, the label shrank as though the rail still occupied part of the canvas. | A compact row of tools leaves the name and feet visible above or beside the drawer. |
| Teleport to a door at 390 × 800, then widen the window to 650 × 800. | The drawer covered the selected model. | The camera refits an untouched selection. A manual turn keeps its own heading and resizing leaves Previous view intact. |
| Open, leave and re-enter the same zone rapidly. | A delayed load could clear current metadata, stall validation or reset the chosen zone. | The active load owns its metadata and the chooser keeps its current selection. |
| Enable WebGPU with no adapter, or open Model Review when the browser rejects the device request. | Cleanup of a partially initialized engine could blank the page. Model Review could remain stuck with the unsupported renderer. | Both views can discard a failed renderer, switch to WebGL and save the working setting. |
| Enable WebGPU on a supported machine. Focus a spawn and resize the window. | The engine could report successful draws over a blank canvas. Resizing could also leave the depth and color buffers at different sizes. | The engine submits complete frames and resizes the buffers with the viewport. The actor, name and selection ring remain visible. |

I also opened the NPC editor, moved a waypoint, changed visibility and
animation settings, previewed and placed a Ruby, set a zone point to the
Qeynos safe point, placed a barrel and saved an alarm trap. The fixture
returned IDs 6001, 7001, 8001 and 9001. I picked and saved a new safe point
in another room and used View to return to it. These checks cover the UI and
request flow. They do not verify production database permissions.

I tested 75 combinations of the available hairstyles and beards on 21
Luclin models. I checked the rendered heads, attachment to the actor's
skeleton, selected style and texture readiness. Some hairstyles contain an
intentionally transparent layer. I checked that the source image was empty
before accepting a hidden layer. Hair and beard colors approximate Spire's
face previews. Clients without the matching equipment archives can still
show the underlying character.

### Saving through Spire's Go controllers

I ran the editor against temporary schemas with copies of the Befallen
and Kaesora records. A loopback test server used the generated read and
create handlers and the zone editor's edit routes. Authentication, the
item search catalog and the filesystem bridge used the local preview.
I checked the stored rows separately after each action.

- **NPC and spawn.** I set spawn #6953’s respawn time to 512 seconds.
  For NPC #36000 I changed Hair style, Hair color, Beard and Beard color
  to 2, 2, 1 and 3. The values survived Reload. The new actor used to lose
  its focused label on Save. It now fits the camera again, including when
  changing size from 3 to 7.5. Previous view returned to the overview.
  After a manual turn, the camera stays where the user left it.
- **Door.** Two tabs started at X 100.125 on door #140. One saved 101.375.
  The other tried to save 102.875. The second tab warned about the change.
  Reload showed 101.375 and the database agreed.
- **Paths.** A seven-second pause on waypoint 1 of grid #1 in Befallen
  survived changing waypoints and reloading. In Kaesora, cancelling Detach
  left grid #10 on spawn #16569. Confirming cleared the link. The count and
  checksum of the 434 waypoint rows were unchanged.
- **Zone.** Changing the Long Name updated the zone list. I reopened
  Befallen under the new name, then restored the original.
- **Locations.** I placed a bookcase, an alarm trap and a zone point,
  reopened them and deleted all three. The bookcase kept heading 32 and
  82% scale. The point targeted South Qeynos at (0, 10, 5). Typing the
  long name originally gave no results. Destination Zone now searches
  both names and the zone ID.

| After saving the same NPC before the fix | After saving with focus retained |
| --- | --- |
| ![The selected gnome's label shrank on Save](images/sage/gnome-label-before.png) | ![Readable label above the newly bearded gnome](images/sage/gnome-label-after.png) |

| Concurrent door edit | Missing grid in Kaesora |
| --- | --- |
| ![Reload offered after the other tab changed the door](images/sage/door-conflict.png) | ![Spawn 16569 offers Retry and Detach for the missing grid](images/sage/missing-grid.png) |

![The saved bookcase after reopening its record and using Teleport](images/sage/bookcase.png)

### Ground items

I placed the test Ruby in Befallen, saved it, reopened the zone and used
Teleport. The record specifies `IT63_ACTORDEF`. The client contains a
sack mesh and texture for that model, but the editor only showed a marker.
A selected point now uses the matching static item from the client cache
or converts that item from the equipment archive. Teleport fits the mesh
beside the drawer. Changing Heading rotates the preview.

I delayed an equipment read and discarded the draft during conversion.
I then tried a nonexistent item number and switched back to `IT63`.
The old mesh never appeared. The only model written in this test was
`it63.glb` in the isolated cache.

Area spawns keep their bounds and marker since they can drop anywhere in
the area. Missing models also keep their marker. I switched between both
modes, reset the draft, deleted the saved item through Spire and confirmed
the test row was gone.

| Before | After |
| --- | --- |
| ![A cyan marker for ground item 12](images/sage/ground-before.png) | ![The selected drop uses the client’s tied sack model](images/sage/ground-after.png) |

## Model review and scene rendering

| Reproduce | What went wrong | Expected result after the fix |
| --- | --- | --- |
| Open Animated Armor (AAM), switch body 0 through 4, and inspect front and side views. | A black silhouette could pass texture validation. The first color correction also exposed inverted texture coordinates and repeated bodies. | Packed DDS channels and row pitch are decoded. The EQG layout selects both the mesh and texture for each skin. |
| Switch from the female Grimling to the male, then reopen the female. Repeat with GAM and GAR. | A second conversion could change bare arms to dark sleeves or change the transparency of the eyes. | Each archive keeps its own version of the image. All four renders match in either load order. |
| Open an Alaran and immediately switch its body. | Model Review could report ready while the material shader was still compiling. | The editor submits a frame with the selected meshes ready before reporting success. A selection change cancels the previous wait. |
| Alternate AKF and AHF several times. | A cached animated skeleton could grow far beyond the camera bounds and disappear. | Instances start from stable source transforms and use native animation tracks. |
| Inspect a male Erudite from the front and side. | Shared motion inflated the right hip joint from its native scale of 0.0234375 to 1. One leg stretched far below the foot. | The offending scale keys use the original pose scale in new conversions and cached models. The leg geometry stays intact. |
| Inspect an NPC in a robe, then return to the base outfit. | Two shared archives exposed no files. Retrying the dedicated body archive could never supply the robe. | Shared player meshes, matching heads and textures load separately from the newer base bodies. |
| Compare alligators, bears, ships, guards and invisible actors in populated zones. | A cached substitute could mask available native art. Invisible actors resembled ordinary humans. | Native art loads when usable. Invisible actors have a translucent selectable guide that preserves their original data. |
| Focus a shardwurm in Great Divide, then compare a gnome and frost giant. | A size-15 wurm grew to 2.5 times its native size and the camera left the cave. Zero and negative sizes could shrink or invert actors. | The original wurm and lava dragon retain their fixed size. Ordinary positive sizes scale proportionally. For unspecified sizes the editor reads the selected client's race and gender default from `racedata.txt`, with a six-unit fallback. |
| Watch bats flap and wurms idle through a full cycle. | Repeated floor correction lifted some moving models. A folded reference pose disqualified valid motion. | Contact uses the validated animation cycle and bounds start from the native pose. |
| Filter the model list so the current selection disappears. Press Next, then use the view buttons on a narrow screen. | The counter was misleading, the first match could be skipped and controls were clipped. | Next starts at the first match. Opening a panel keeps the preview in the remaining canvas area. |
| Filter to CDM, choose a different outfit and try the arrow keys. | Navigating a one-item list reset the selected body. | The counter reads “1 model”. Previous and Next are disabled once the only result is selected and the arrow keys keep the chosen outfit. |
| Compare a reflective crystal with a matte character. | The reflection adjustment also changed the light on unrelated models. | Only a model with its own reflection map uses the new lighting setting. |
| Open South Qeynos from above, then approach a rat and leave the zone. | Offscreen actors could be measured against the original skeleton. In one run the checks reported 21 labels inside rats. | Pausing captures the animated pose for measurement. The rat resumes its idle motion on approach and the scene releases those animation tracks on exit. |
| Enable Face focus on the alligator, a bear and a Shissar. Let each idle run and try the frame slider. | A fixed near plane cut through small faces. Moving heads left the view and parts disappeared when the renderer tested their original positions. | The camera follows the face joint with a proportional near plane. The single-actor scene keeps all visible parts through the clip. |
| Select Front, Side and Rear, drag on the canvas, then press an arrow key. | The QA rear view used a quarter turn. The orbit camera could also take the model navigation keys. | Rear faces away from the camera. Arrow keys navigate models consistently after a drag. |
| Try the review buttons on a short laptop display. | The form pushed both review actions below the fold. | Actions fit at 1280 × 720. On phones, switching panels leaves a visible part of the stage for the model. |

![Coldain in the second outfit, paused in Face focus](images/sage/coldain-review.png)

### Comparing appearances at one frame

Open the female Iksar (`IKF`) in Model Review, turn on Face focus, choose
`c02`, pause and scrub to a frame. Changing the body used to start `o01`
and move the head. The editor now checks that the clip is valid on the
new rig and restores the frame and playback state for the same model.
A different model still starts with its own default animation.

These two captures show frame 24.3 of `c02`. I also changed the helm,
resumed playback and paused again. The browser test checks the actual
Babylon animation frame against the slider after each appearance change.

| Face 0 | Face 4 |
| --- | --- |
| ![Female Iksar with dark facial markings](images/sage/iksar-face-0.png) | ![Same Iksar pose with purple and green markings](images/sage/iksar-face-4.png) |

### Additional archive checks

I used both an existing converted cache and a test directory containing
client archives alone. These are useful examples to check on a different
client build.

| Models | Symptom and correction |
| --- | --- |
| FRF, FRM, SHF, MAR | A Froglok could stand in a T-pose. Some entries showed another gender or a human. The reader handles both track naming schemes and looks for native rigs before substitutes. |
| QCF, BRF, BRM, FEF, GFF, SHF | Several face maps were upside down. Newly exported material metadata distinguishes the converted UVs from old untagged heads. |
| BKN, SSN, DPF, DPM, COK, PIF, FAF | Eyes, arms, riders, crowns and wings could disappear. Primary parts keep their own faces and joints. Only interchangeable heads get swapped. |
| GAL, MUH, REM, SIF, SKL | A nominally loaded material could be transparent, flat gray or missing clothing. Conversion handles bitmap signatures, unused alpha channels, shared texture names and the spectral robe. |
| GOM and GOL | A golem could mix stone, ice and metal. Reopening Body 1 after viewing the other rig could turn stone into ice. Each rig keeps its own images and fills in missing sets from other archives. All six bodies on each rig matched in both loading orders and after reopening the page. |
| FIS, EYE, I30 | The fish variants were mistaken for heads, the Eye for an Evil Eye, and the water column for its invisible placement box. The importer follows the actual mesh references. |
| BRL, G00–G05, I10, OBJ_BLIMP | Barrels appeared broken on entry. Banner emblems replaced the fabric. A rock normal and the blimp lamp color were missing. The renderer preserves the intact pose, separate banner layers, archive-local maps and vertex colors. |
| T05, T06, GFR, GFS, FGT | Incorrect skin influences could stretch vertices. A later mesh could replace the body. Joint weights are normalized and equipment stays attached to the correct body. |
| XHF, ALA, I31 | A female ghost loaded a male face, later Alaran variants were inaccessible and a toy used the normal map for color. The exporter uses the available local maps and loads the chosen body on demand. |
| NBT, LEE, MDR | Valid bat, leech and dragon motion could trigger the inverted-head check. The check accounts for whole-body turns and the native neck pose. |
| DER, BAT | The bottom of the model could dip below the floor between the six pose checks. Clips with large vertical movement get a denser pass through the whole loop. |
| ASM | A statue could open mid-collapse. It starts intact. The motion check samples its collapse separately and restores the standing pose. |
| IMP, SRV | With an empty cache the imp could load only its death pose and the Sun Revenant could appear human. The importer finds the shared Gargoyle animation and the Revenant’s own archive. |
| AAM, AVI, CUB, SHA, WOF | A zone could cache an older copy of a character before Model Review opened. The loader checks the source and requests the preferred rig once. |
| DVS, G00–G04 | A complete body could be attached again as a head. Each banner could receive five sets of motion tracks. Full bodies are alternate skins and each banner keeps its own animation. |
| GNL, UNM, ALG | Five gnoll choices shared one appearance, a dark unicorn kept a white mane and a ghost needed a texture from a second archive. Skin mapping now skips a verified placeholder, colors the matching head and loads the missing map without importing the other actor. |
| CDM, CDF, BUR, DRE | The Coldain outfits looked identical, and the egg selector stopped at 5. The editor lists full bodies from the mesh archive even if the skin table is missing or incomplete. It skips partial limbs. |
| I29, I25 | A sealed case offered one relic and the opaque glass hid it. The Helm control now lists the eight attachments in the case archive and the optional bottle around the airship. Additive glass lets the item show through. |
| LUC, LU2, LU3, skin 3 | The shadow was edge-on and filled 0.2% of the viewport height. The camera now looks down at flat ground meshes from each selected angle. The two related actors use the shadow map from the original archive. |
| BGM, BAF, BAM, ICF, ICM, ICN, IKF | Opening zones in different orders could give a model the wrong motion library. Character conversion now uses the matching archive and checks the rig before attaching tracks. |
| I14, CRY, WAE | Crystal facets and water effects were nearly black. The renderer reads the supplied reflection map and intensity. It approximates legacy shininess with PBR roughness. |
| B09, OBJ_BLIMP, SIF | A texture with the same name from a different archive could change a prop or a robe on the next visit. The importer keeps those names separate. |
| B04 | A missing shader reference could send the reader outside the string table. The reader accepts the missing value and checks the bounds of actual strings. |
| GSF, GSM, GSN | Opening an invisible effect guide could convert its archive twice. The loader recognizes a successful guide conversion on the first pass. |
| GNM in Iceclad | Four gnomes borrowed label measurements from a shorter hairstyle. Bounds now account for the active hair and beard meshes. All 219 tested actors cleared their labels. |

In the local I30 archive, the MDS body uses the key `i30`. I verified that
it already displayed the 1,024-triangle water column. In a disposable copy
I replaced the MDS body with a 12-triangle MOD stored under `i30.mod`.
The editor showed those 12 triangles. Both layouts now select the column
from `it12096.mod` when the character mesh is a placement box.

An entry can be usable without having exact artwork. The inspector identifies
substitutes and editor guides. For example, this client has no Faun model, so
the preview uses the Satyr. A guide or substitute never changes the race or
gender stored in the spawn. Some compact rigs only provide a usable static
pose. The audit treats these separately from actors with live motion.

## Zone exports

I selected a dwarf in Befallen and downloaded both formats, then repeated
with Static Objects and Export Objects enabled. The original GLB optimizer
failed on mixed versions of glTF Transform. With props, the fallback file
also had 106 zero-length normals on unused vertices or collapsed triangles.
The export now uses matching library versions and repairs invalid normals
in the file without modifying the live meshes.

| Export | Placements including terrain | Triangles including instances | GLB size | STL size |
| --- | ---: | ---: | ---: | ---: |
| Terrain | 1 | 23,290 | 2.23 MB | 1.16 MB |
| Terrain with props | 347 | 64,406 | 6.95 MB | 3.22 MB |

Both GLBs passed the Khronos validator with zero errors and warnings.
The validator reported unused data and degenerate triangles as
informational. I counted triangles for each placement because the second
GLB reuses 35 meshes. One primitive uses positions directly without an
index buffer. All textures were embedded. The STL files contained
finite coordinates, and neither format included editor overlays. The active
scene kept the same transforms, material count and mesh count.

## Checks beyond the standard profiles

The visual baseline keeps all 53 previous cases and adds front and rear
views of both Coldain models. The corrected poses and camera targets
changed the pixel comparisons. Twenty-five existing cases also changed
vertex counts and materials, and eleven changed skeletons. I reviewed the
rendered views and repeated the tests against the saved baseline. The race
preview deliberately centers the head, so its close views can cut off the
lower body. I also checked the full-body views in Model Review.

One intermediate run timed out on the front view of `qcf`. Chromium
could not fetch Spire's vendor script from the local preview. The next
view loaded the same script and the QA report incorrectly marked the
first request as recovered. It also linked to the wrong screenshot.
I reproduced this by blocking that request once in Chromium. The report
now shows the failed request and the screenshot from that attempt. The
two successful rear renders left the failed front view intact.
On the release build, all 57 cases passed twice against the saved
baseline with no failed requests or browser errors.

I checked the same 820 catalog entries with an existing cache, with only
client archives and after visiting populated zones. At that stage, the
three runs agreed on the chosen assets, geometry, texture content and
animation counts. The catalog included 733 animated entries, 59 aliases,
19 props and nine entries with a static pose.

I checked the first frame that Model Review reported as ready on twelve
characters. Before the fix, the AKF preview produced four empty frames
before the model appeared. All twelve had visible pixels on the first
ready frame after the fix.

I then rendered 1,671 individual selections in both Chrome with WebGPU
and Edge with WebGL. These covered the 820 base
entries, 598 additional bodies on 189 models and 253 attachments on 75
models. The checks included the chosen body and head, texture pixels and
visible geometry. The assets, heads, vertex counts and sampled texture
pixels matched across the two runs. I changed one option at a time.
An attachment passing on the default body does not guarantee a fit on
every alternate body.

I also scanned 473 S3D archives. Of 13,660 texture keys, 4,922 had
conflicting data or material settings across sources. I repeated the
1,671 selections against an older populated cache. All matched the
clean conversions for model, head, vertex count and sampled texture pixels.

In 33 zones I toggled Water and Effects, Collision Boundaries and Show
Regions. I checked 4,279 regions and 51 boundary groups. Camera and
terrain picks stayed the same. Plane of Shadow had a client map but no
entry in the database snapshot, so I supplied a temporary zone picker
entry just for the map check.

I tested 234 terrain jumps across those 33 zones and repeated the check
with 236 jumps after changing the overview. For each jump, I cast a ray
back through the center of the viewport. It returned to the original spot
within 0.2 units without an intervening wall. The largest error in the
second run was 0.099 units. In Befallen and the Plane of Mischief, a level
approach to vertical walls kept the camera clear of the ceiling.

I also checked 177 animated examples across twelve populated zones
at up to 197 points per loop. In 34,767 sampled poses, the feet or body
stayed above the floor and the nameplate cleared the head. That includes
both tested Iksar heads in Kaesora. These are sampled checks on one client
build. They cannot establish exact parity with every game client.

I checked focus on 2,666 visible spawns across the twelve zones. Every
center sight line was clear. One upper sample intersected a bone arch in
Field of Bone, just behind the scaled wolf at spawn #14246. I inspected the
render from the editor and could see the wolf and its label. I also checked
a dwarf, that wolf, a ship and a spider at 19 viewport sizes each.

I used Chromium touch emulation to move and cancel a door, then rotate it
45°, scale it to 150% and save it without a keyboard. Before the fix, 24 of
64 rapid tool changes used the previous mode. After the fix, all 64 gestures
worked with mobile emulation on and all 64 worked with it off. I repeated
the complete edit five times, checking the request count, saved values
and scene. I did not test a physical phone or tablet.

I repeated all 151 UI tests with the installed Edge browser and Playwright's
device scale factor set to 1.5. At this scale, the 768 × 1024 layout left
491.4375 CSS pixels above the docked editor for the scene. Rounding that
height before scaling produced a 736-pixel buffer instead of 737. The editor now scales
the measured canvas rectangle and rounds once. I checked both dimensions
at 768 × 1024, 390 × 896 and 1280 × 720.

The waypoint drag check could also start before the label had drawn at
its world position. The test now picks from completed frames. I repeated
the drag and cancel gesture 32 times in one session, then dropped the
waypoint and checked the saved coordinates and camera heading.

The interactive browser exposed WebGPU without an adapter. I verified
WebGL recovery there and separately simulated a failed device request.
Chrome and Edge could use an NVIDIA RTX 4070 SUPER. I checked the pixels
in the displayed image, switched renderers, resized Befallen with a spawn
selected and checked the saved setting. Babylon 7.54.3 supports the
adapter information exposed by these browsers. The previous 7.2.1 build
called a removed method. These results cover one graphics card.

<img src="images/sage/touch-editing.png" alt="Befallen door being rotated with touch controls" width="260">

All 23 targeted Go tests ran against a disposable MariaDB instance with no
skips. These included a round trip for the four hair and beard fields,
rejection of a stale appearance edit and a distinct response for a missing
grid. The wider Go test selection from the container workflow also passed
locally, and I cross-compiled the server for Linux ARM64.

I built the production frontend on Windows and in Ubuntu under WSL with
Node 22.23.4. Both builds used fresh archives of the committed frontend
and clean installs. Linux also used a new npm cache. I checked the copied
Sage bundles and ran the editor tests on both systems. The 1,252 Sage files in the
Linux and Windows builds matched byte for byte, excluding source maps.
The same two CSS ordering warnings for the navigation bar and back-to-top
control also appeared when building the unchanged base branch.
Docker's Linux engine was unavailable locally.

One Rivervale visit showed 142 source spawns instead of 148. On Windows,
the MySQL command-line client sometimes exited successfully with the last
block of output missing. Six of 300 uncached reads were incomplete across
Rivervale, Blackburrow and Kaesora. The preview flushes each query, checks
for an end marker and retries incomplete reads up to twice. All 900 repeat
reads returned the expected counts. Repeated zone validation now also
compares source counts between visits.

I ran 20 rounds with 16 concurrent workers against each file bridge.
All 961 operations per run completed without an HTTP error or an internal
retry. The preview used its in-memory cache. The Go handlers wrote files
to the disposable copy and returned the original bytes.

During a frontend rebuild, the preview accepted a request for a missing
index and never finished the response. This stalled the browser suite
before its first test. The server now returns an uncached HTTP 503 until
the file is available. I removed and restored a temporary index 50 times,
checking the root, the direct index path and both forms of the Sage route.
All 400 requests while the file was missing returned 503 and the next
400 requests with the file present returned the current page. No server
restart was necessary.

## Repeatable checks

Run these commands from the repository root after building the frontend,
including the Sage embed. Set `$client` to a local client directory with
archives and a populated cache and `$preview` to the URL of a disposable
database-backed preview. The Playwright tests create their own isolated
previews but the Playwright config also checks that the base URL responds.
Set `SPIRE_ZONE_COPY_TEST_DSN` to a disposable MariaDB instance with
permission to create test schemas to include the Go integration tests.

The UI suite uses bundled Chromium in full headless mode. Install it with
`npx playwright install chromium`. In a Linux test with Headless Shell,
acquiring pointer lock sent a move to (0, 0) with no buttons held. That
ended the camera drag before the first real movement. For background
testing on a shared machine, run the suite in a Linux environment with
no desktop display attached.

```powershell
$env:SPIRE_SAGE_EQ_DIR = $client
$env:PLAYWRIGHT_BASE_URL = $preview
npm test --prefix frontend/eqsage-embed
npm run test:sage-qa
go test -count=1 -timeout=10m ./internal/http/controllers -run '^Test(ZoneEditor|ZoneCopy|Sage)'
npx playwright test tests/sage-embed.spec.ts tests/sage-preview-api.spec.ts tests/sage-preview-ui.spec.ts --workers=1
npm run qa:sage:matrix -- --base-url $preview --eq-dir $client
npm run qa:sage:soak -- --base-url $preview --eq-dir $client
npm run qa:sage:models -- --base-url $preview --eq-dir $client
npm run qa:sage:viewer -- --base-url $preview --eq-dir $client
npm run qa:sage:compact -- --base-url $preview --eq-dir $client
npm run qa:sage:fs -- --base-url $preview --eq-dir $client --rounds 20 --concurrency 16
npm run qa:sage:review-feedback -- --base-url $preview --eq-dir $client
npm run qa:sage:full -- --base-url $preview --eq-dir $client
```

For the clean-start run, use a new preview process and set `$copy` to a
disposable copy of the client archives without an `eqsage` folder. Include
secondary object archives such as `iceclad_2_obj.s3d`. This PowerShell 7
example runs only the zone checks. Confirm the chosen client in `plan.json`.

```powershell
if (!$copy -or !(Test-Path -LiteralPath "$copy/qeynos.s3d")) { throw 'Set $copy to the archive directory' }
if (Test-Path -LiteralPath "$copy/eqsage") { throw 'Use a copy without generated assets' }
New-Item -ItemType Directory -Path "$copy/eqsage/models","$copy/eqsage/textures" -Force
$zones = Get-Content -Raw tools/sage-qa/profiles/matrix.json | ConvertFrom-Json
$zones.name = 'fresh-archives'
$zones.visualSamples = @()
$plan = Join-Path ([IO.Path]::GetTempPath()) ("sage-" + [guid]::NewGuid() + ".json")
try {
    $zones | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $plan -Encoding utf8NoBOM
    npm run qa:sage -- --profile $plan --base-url $preview --eq-dir $copy --no-race-audit --no-static-texture-audit
} finally {
    Remove-Item -LiteralPath $plan
}
```

On a machine with WebGPU, repeat the renderer checks with an installed
browser. Use `msedge` for Edge or `chrome` for Chrome. A silent WebGL
fallback fails the hardware checks.

```powershell
$env:SPIRE_SAGE_WEBGPU_CHANNEL = 'chrome'
npx playwright test tests/sage-preview-ui.spec.ts -g 'ocean above the seabed|renders colored pixels|keeps the focused spawn visible|frames the selected door in|model review in WebGL|restores the zone in WebGL'
Remove-Item Env:SPIRE_SAGE_WEBGPU_CHANNEL
```

Use the [Sage QA guide](../../tools/sage-qa/README.md) for the profile
definitions and artifact format. Compare real screenshots as well as the
reported pass counts. A loaded texture can still be blank, flipped or
mapped to the wrong part of a mesh.
