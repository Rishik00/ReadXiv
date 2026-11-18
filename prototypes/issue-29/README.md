# Home studies for issue #29

Run `node prototypes/issue-29/serve.mjs` from the repository root, then open
`http://localhost:8765/`. Set `PORT` to use another port.

## Round 4 (`v4/`): iterations on Stage

Each study composes the greeting, the bar, the Continue paper, the important
papers, and the numbers (time read, streak, active days, papers opened per day,
library by status) as one surface. Stats are no longer a separate view.

1. **Wheel:** two scenes. The bar is a serif underline that docks as a pill;
   important papers sit on a picker wheel (J/K or the mouse wheel turns it).
2. **Shelf:** a capsule bar whose chip flips Find → Add; Continue and important
   papers form a horizontal shelf of cards; the numbers are the shelf's floor.
3. **Timeline:** one screen. Important papers are pinned on the 30-day reading
   chart at the day each was last opened; the bar is a bottom island.
4. **Reel:** twin Find / Add capsules; Continue and each important paper get a
   full scene (J/K or ↓/↑, 1–7 to jump).
5. **Lens:** Seam evolved. The band across the frame is the bar; the desk is a
   list whose selected row opens in place; numbers sit beside the greeting.
6. **Horizon:** no scrolling. The bar sits on a horizon line, the reading chart
   is the skyline, important papers glide along the ground under a caret.

Round 3's Seam and Stage remain in `v3/` as references.

## Keys

One key per destination, mirroring the slash commands in `Home.jsx`:
`L` Library, `A` Add, `U` Upload, `C` Collections, `B` Backup, `?` Help.
On the page: `/` or `Ctrl/Cmd+K` find, `R` resume, `J`/`K` move through
important papers, `Enter` open, `Esc` back out, `G` new greeting, `[`/`]`
switch studies. Shortcuts pause while typing.

The bar has two modes. Find searches (`status:reading` filters; typing a
command name such as "library" offers it). Add (`A`, or `Tab` from Find) takes
any number of pasted arXiv links, IDs, or PDF URLs, marks duplicates and papers
already in the pile, and `Enter` adds the rest.

Review aid: `?q=attention` types into the bar and `?keys=a` replays keys on
load. Shared code lives in `v4/v4.css` and `v4/v4.js`. Paper data is
illustrative and nothing changes the library.
