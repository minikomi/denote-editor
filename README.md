# Denote Web

A mobile-friendly web interface for viewing and editing [Denote](https://protesilaos.com/emacs/denote) org-mode notes.

![Denote Web](https://img.shields.io/badge/license-MIT-blue.svg)

## Features

- **View & Edit** - Browse and edit your Denote notes from any device
- **Mobile-first** - Touch-friendly UI optimized for phones
- **Quick Journal** - One-tap daily journal entries with timestamps
- **Quick Capture** - Fast note capture for ideas on the go
- **Search** - Full-text search across all notes
- **Tags** - Filter notes by Denote tags
- **Backlinks** - See which notes link to the current note
- **Images** - Upload, resize, and embed images
- **PWA** - Install as a Progressive Web App
- **Version History** - Browse and restore previous versions (via .stversions)

## Org-mode Support

- Headings (collapsible)
- Bold, italic, code, verbatim
- Links (web, denote:, attachment:)
- Checklists
- Tables
- Source blocks
- Quote blocks
- Images (inline and attached)

## Installation

### Prerequisites

- Go 1.21+
- A directory of Denote org-mode notes

### Build

```bash
git clone https://github.com/minikomi/denote-editor.git
cd denote-editor
npm install
npm run build
```

`npm run build` bundles CodeMirror assets and builds Go binaries:
- `denote-srv`
- `publish-notes`

### Run

```bash
./denote-srv -notes /path/to/your/notes -listen :8000
```

Flags:
- `-notes` - Path to your Denote notes directory (default: `$HOME/org/notes`)
- `-listen` - Address to listen on (default: `:8000`)

### Development

Prepare a disposable dev notes directory:

```bash
npm run setupdev
```

This copies `testnotes/` to `tmp/testnotes` so local editing does not mutate tracked fixture notes.

Run the dev server with rebuild-on-change:

```bash
npm run dev
```

### Run as a systemd service

1. Edit `denote-web.service` with your paths
2. Install:

```bash
sudo cp denote-web.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable denote-web
sudo systemctl start denote-web
```

## Usage

Open `http://localhost:8000` in your browser.

- **Home** - List all notes, search, filter by tag
- **View** - Read a note with rendered org-mode
- **Edit** - Edit title, tags, date, and body
- **Journal** (`/journal`) - Quick daily journal entry
- **Capture** (`/capture`) - Quick note capture

### PWA Installation

On mobile, use "Add to Home Screen" to install as an app.

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for detailed documentation of features, endpoints, and design decisions.

## License

MIT - see [LICENSE](LICENSE)
