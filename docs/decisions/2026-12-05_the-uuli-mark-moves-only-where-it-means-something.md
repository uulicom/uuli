# The Uuli mark moves only where it means something

Decision (2026-12-05, @joshxpierce): the app wears the Uuli mark from the brand kit everywhere a mark shows, in place of the New Altitude mark and the placeholder ring. It is one drawing, only scaled: never redrawn for a small size, never heavier, never stretched, no glow, shadow or blur. It draws itself in at four moments and is still everywhere else.

- **The mark.** The word uuli drawn as an elephant: each U is a leg, the l and the i are a leg, the dot of the i is the eye. In orb colours (the four bands, left to right) or in one colour. On screen the bare mark is never under 48 px wide; smaller than that it sits on the app's tile (the night square, the same picture as the app icon). The menu bar is the one bare use below 48: the same mark, 27 by 15.
- **Where it moves.** The draw-in is the kit's: from the trunk tip over the back, both U's, the l and the i, then the eye springs out and lands.
  - The landing: it draws once and stays, because this is where a person first meets Uuli. The mark is the name there, so the word beside it is gone.
  - The run screen: it draws again and again while Uuli reads the Mac and the AI writes, and rests when the run ends, because the wait is long and this is Uuli at work.
  - The folded HUD doubles its circle from 34 to 68 points and loops the draw-in while a decision needs attention. The count stays still. Opening the HUD, dragging it or showing a voice status pauses the reminder. The last decision clears it.
  - The shell's loading window: it draws again and again while Uuli starts, because the first start can take a minute.
- **Where it is still.** The sidebar (the mark in orb colours as the name, at the start of the top row, with the person's orb at its end), the tab icon, the app icon, the Dock, the menu bar and the README banner's page: each is seen all day, and a thing that repeats should not ask to be watched.
- **The menu bar stays still for now.** At 27 by 15 the strokes are two pixels wide and a half-drawn mark reads as a broken icon, and the shell has no signal yet for "Uuli is working". The menu bar module to come can swap frames if that changes.
- **Reduced motion.** A person who asked for less motion sees the finished mark in all four places.
- **The orb is not the mark.** The orb is the person; the mark is Uuli. The kit's "orb" variant means the orb's colours, so the orb's behaviour did not change.
- Code: `apps/core/src/lib/brand/` (`mark.ts` the geometry, `Logo.svelte` still, `UuliDraw.svelte` and `draw.css` the draw-in), `lib/shell/Sidebar.svelte`, `routes/+page.svelte`, `lib/flow/RunScreen.svelte`, `apps/core/static/favicon.svg`, `apps/desktop/loading/`, `apps/desktop/src-tauri/icons/` and `tray_image` in `src-tauri/src/main.rs`.
