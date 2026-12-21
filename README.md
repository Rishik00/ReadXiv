# readxiv

ReadXiv is a personal research companion for collecting and reading arXiv papers.

This repository includes a CLI that can be linked locally and used from any terminal.

## Install

ReadXiv is not published to npm and does not have a packaged desktop installer yet. Install it from source:

```bash
git clone https://github.com/Rishik00/ReadXiv.git
cd ReadXiv
npm run install:all
npm run build
npm link
```

`npm link` makes the `readxiv` command available globally on the current machine.

Initialize local data if this is a fresh setup:

```bash
readxiv init
```

## Quick Start

```bash
# Start the development website from any terminal
readxiv

# Start the Electron desktop app
readxiv --app

# Add papers
readxiv add:https://arxiv.org/abs/2301.07041
readxiv add:2301.07041

# Export database to Excel
readxiv exportdb

# Remove paper
readxiv remove:2301.07041
```

## CLI Commands

### App and setup

- `readxiv`
  Starts the backend and frontend in development mode and opens the website.

- `readxiv --app`
  Starts the Electron desktop app from the current production client build. DevTools stay closed by default.

- `readxiv init`  
  Creates `~/.papyrus/`, initializes `papyrus.db`, writes default config, installs `client` and `server` dependencies.

- `readxiv start:client`  
  Starts backend and frontend in development mode and opens browser to `http://localhost:5173`.

- `readxiv serve`
  Starts the production web app in the background, opens `http://localhost:7474`, and can be run from any directory.

- `readxiv stop`  
  Stops the background ReadXiv server started by `readxiv serve` or CLI automation.

### Paper management

- `readxiv add:<arxiv_link_or_id>` or `readxiv add <arxiv_link_or_id>`  
  Adds a paper by arXiv URL or id.

- `readxiv remove:<arxiv_link_or_id>` or `readxiv remove <arxiv_link_or_id>`  
  Removes paper from DB and deletes matching local PDF/notes files.

- `readxiv exportdb [output_path]`  
  Exports all papers to an `.xlsx` file. Default output is your Downloads folder.

## Data Storage

ReadXiv stores data in `~/.papyrus/`:

- `papyrus.db` - SQLite database
- `pdfs/` - downloaded PDF files
- `notes/` - Markdown notes
- `notes/images/` - images uploaded or pasted into notes
- `canvas/` - canvas data
- `config.json` - local app/server configuration

## Notes: images and equations

Run `npm run dev` and open a paper's Notes tab. Use the image button to
upload a PNG, JPEG, GIF, or WebP (up to 10 MB), or paste/drop an image into
the editor. Image settings support alt text and resizing. Uploaded images
stay on the local server and work without an internet connection; include
`notes/images/` when copying your notes to another machine. Database-only
backups do not include notes or images.

Use **Inline equation** or **Display equation**, or type `$x^2$` and
`$$x^2$$`. Like Obsidian, `$…$` uses two dollar signs total for inline math,
and `$$…$$` uses four total for a display block. Type `$$` on an empty line
and press Enter to start a multiline block; close it with `$$` on a new line.
Click an equation (or focus it and press Enter) to edit its source
with a live KaTeX preview. Display equations accept multiline LaTeX such as
`aligned` and `bmatrix`. Enter finishes inline editing; Ctrl/Cmd+Enter finishes
display editing. Escape or clicking outside also finishes editing. Errors
appear beside the source so you can correct them. Notes still autosave as
Markdown, using `$…$` and `$$…$$` for math.

The PDF toolbar also includes **Bookmark this page**, **Bookmarks**, and
**Select figure for notes**. Bookmarks are saved in the library database.
For a figure, drag a rectangle on one page, then choose **Add figure to notes**;
the crop is saved locally with a source link back to that PDF page.

Clicking a PDF citation opens **References** without moving your reading
position. The cited PDF entry is shown and a matching reference is selected
when its title or paper ID can be identified. References without an arXiv ID
are visible too; adding to the library still requires an arXiv ID. Ordinary
section/figure links keep their PDF navigation. This requires links and text
in the PDF; scanned or unlinked citations retain the PDF's existing behavior.

## Publish Checklist

1. Update package name/scope in `package.json` (for example `@your-scope/readxiv`).
2. Bump version: `npm version patch` (or `minor`/`major`).
3. Verify package contents: `npm pack --dry-run`.
4. Login to npm: `npm login`.
5. Publish scoped package: `npm publish --access public`.

## Todoist (optional)

Open **Settings** in ReadXiv (press `s` on Home), use the **Todoist** section: paste your [Todoist API token](https://app.todoist.com/app/settings/integrations), choose Inbox or a project (or create **ReadXiv Todoist**), then Save. Data is stored in `~/.papyrus/config.json` on that machine.

Optional: set `TODOIST_API_TOKEN` and `TODOIST_PROJECT_ID` on the **server process** to override the file. See **Help** in the app.

## One-click add link

Any page (for example Roundup) can add a paper with a plain link:

```
http://localhost:7474/add?arxiv=2301.07041
```

`arxiv` takes an ID or an arXiv link. The paper is added as Queued (title, authors and PDF load in the background); a paper already in the library is left alone. Over Tailscale, use the machine's Tailscale name instead of `localhost`.

## Reproduce toggle (Notion, optional)

In the **Library**, select a paper and run **Reproduce** from the actions rail (Tab), or press `r`. The browser extension popup has the same switch. It sends the paper to the Notion database "Reproduction Letters" (Name, Status = "To reproduce", arXiv ID, Paper, Authors, Code, Added). A paper already there (same arXiv ID) is not added twice. Turning it off only clears it in ReadXiv; the Notion row stays.

Setup:

1. The token is `NOTION_TOKEN` (or `NOTION_API_KEY`), the same one idea-cli uses. A process only sees environment variables that existed when it started, so after setting it, quit ReadXiv and open a **new** terminal before `npm run dev`.
2. The "Reproduction Letters" database and data source IDs are built in. To use another database, set `READXIV_NOTION_REPRO_DATABASE_ID` / `READXIV_NOTION_REPRO_DATA_SOURCE_ID`, or `notionReproDatabaseId` / `notionReproDataSourceId` in `~/.papyrus/config.json`.
3. In Notion, share the database with the integration: open it, then **••• → Connections**, and add the integration.

Check the setup (reads only, writes nothing):

```bash
curl http://localhost:7474/api/papers/reproduce/setup
```

## Local Development

Install dependencies:

```bash
npm run install:all
```

Run web stack:

```bash
npm run dev
```

Run the desktop app with live client and server updates:

```bash
npm run electron:dev
```

The development desktop server watches backend files and reloads when they change.
If an older app session reports that image upload is unavailable, close and restart
ReadXiv once to load the current server and enable watching.

Run CLI locally without publishing:

```bash
npm run cli -- --help
```

Link globally for testing:

```bash
npm run build
npm link
readxiv
```
