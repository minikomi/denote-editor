# Denote Web - Instructions & Documentation

A web-based editor and viewer for [Denote](https://protesilaos.com/emacs/denote) org-mode notes.

## Overview

Denote Web provides a mobile-friendly web interface for viewing and editing Denote-formatted org-mode notes. It's built with Go on the backend and vanilla JavaScript on the frontend.

## Architecture

### Server Side (Go)

**Main Components:**
- `cmd/srv/main.go` - Entry point, parses flags and starts server
- `srv/server.go` - HTTP handlers and routing
- `srv/org/parser.go` - Org-mode parser and HTML renderer

**Server Configuration:**
```bash
./denote-srv -notes ~/org/notes -addr :8000
```

**Routes:**
| Route | Handler | Description |
|-------|---------|-------------|
| `GET /` | HandleList | Lists all notes with search/filter |
| `GET /note/:id` | HandleView | View a note as rendered HTML |
| `GET /note/:id/edit` | HandleEdit | Edit a note in the editor |
| `POST /note/:id/save` | HandleSave | Save note changes (JSON body) |
| `POST /note/new` | HandleNew | Create a new note |
| `GET /api/tags` | HandleTags | Get all unique tags (for autocomplete) |
| `POST /api/upload-image` | HandleUploadImage | Upload an image |
| `GET /static/*` | Static files | CSS, JS assets |
| `GET /images/*` | Image files | Uploaded images |

### Org-Mode Parser (`srv/org/parser.go`)

Parses Denote org files and converts to HTML.

**Supported Syntax:**
- **Headers**: `* Level 1`, `** Level 2`, etc. → `<h1>`, `<h2>`, etc.
- **Lists**: `- item` or `+ item` with nesting via indentation
- **Ordered lists**: `1. item`
- **Links**: `[[url][label]]` or `[[url]]`
- **Images**: `[[file:images/foo.jpg]]` → `<img>` tag
- **Bold**: `*text*` → `<strong>`
- **Italic**: `/text/` → `<em>`
- **Code**: `~text~` or `=text=` → `<code>`
- **Code blocks**: `#+begin_src` ... `#+end_src`
- **Tables**: `| col1 | col2 |` format

**Nested List Implementation:**
Lists track indentation with a stack. When indent increases, a new `<ul>` is opened inside the current `<li>`. When indent decreases, lists are closed back to the appropriate level.

**Frontmatter Parsing:**
```org
#+title:      Note Title
#+date:       [2025-01-15 Wed 19:03]
#+filetags:   :tag1:tag2:
#+identifier: 20250115T190342
```

### Frontend

**Files:**
- `srv/templates/edit.html` - Editor page (self-contained with inline CSS/JS)
- `srv/templates/view.html` - View page
- `srv/templates/index.html` - Note list
- `srv/static/zen.css` - Shared styles

## Editor Features

### Header Folding

Headers can be collapsed to hide their content.

**Implementation:**
- Headers have `data-level` attribute (1, 2, 3, etc.)
- Folded headers get `.folded` class and `[...]` indicator
- Children are hidden via `display: none`
- Fold state is tracked per-header by text content

**Nested Folding:**
When unfolding a parent, the code respects nested folded headers - it won't show children of a still-folded nested header. Uses a `skipUntilLevel` tracker to skip over folded subtrees.

**Fold State Preservation:**
When the editor re-renders (e.g., after indent/dedent), fold state is saved by header text content and restored after render.

### Cycle Fold Button (⋯)

Cycles through three fold states:
1. **State 0**: All top-level headers folded
2. **State 1**: Top-level open, second-level folded  
3. **State 2**: All open

Automatically detects the minimum header levels present in the document.

### Gutter

The left gutter shows fold toggles (▾/▸) for headers. Toggles are positioned absolutely based on header positions and update on scroll/edit.

### Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `,h` | Insert new header line below cursor, matching nearest previous header level |
| `,l` | Insert new list item below cursor, matching current line's indentation if it's a list |
| `Tab` | Indent line (add `*` for headers, 2 spaces for other lines) |
| `Shift+Tab` | Dedent line (remove `*` for headers, 2 spaces for other lines) |

### Toolbar Actions

| Button | Action | Description |
|--------|--------|-------------|
| ↩ | undo | Undo last change |
| ↪ | redo | Redo |
| ← | dedent | Remove indentation or header level |
| → | indent | Add indentation or header level |
| H | heading | Convert line to heading |
| • | list | Convert line to list item |
| 🔗 | link | Insert org link |
| 🖼 | image | Upload and insert image |
| ▲ | move-up | Move block up |
| ▼ | move-down | Move block down |
| ⋯ | cycle-fold | Cycle fold state |

### Mobile Touch Handling

Toolbar and gutter buttons use special touch handling to prevent the keyboard from closing:

```javascript
// Prevent focus loss
toolbar.addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) {
        e.preventDefault();
    }
});

// Track touch for manual click handling
toolbar.addEventListener('touchstart', (e) => {
    if (btn) {
        e.preventDefault(); // Prevents focus change
        touchedBtn = btn;
    }
}, { passive: false });

toolbar.addEventListener('touchend', (e) => {
    if (touchedBtn) {
        handleToolbarAction(touchedBtn);
        touchedBtn = null;
    }
});
```

This prevents the default button focus behavior that would close the mobile keyboard.

### Block Moving

Headers and list items can be moved up/down while preserving their children:

- **Headers**: Moves the header plus all content until the next same-or-higher level header
- **List items**: Moves the item plus all deeper-indented children

### Auto-Save

Changes trigger a debounced save (1 second delay). Status indicator shows:
- 🟢 Green dot: Saved
- 🟡 Yellow dot: Saving
- No dot: Unchanged

### Line Types

Lines are classified by regex matching:
- **Header**: `/^(\*+)\s/` - Has `data-level`, `.header` class
- **List**: `/^(\s*)([-+])\s/` - Has `data-indent`, `data-blockType="list"`
- **Image**: `/\[\[file:(images\/[^\]]+\.(jpg|jpeg|png|gif|webp))\]\]/i`

### Enter Key Handling

Smart newline insertion:
- In a list item: Creates new list item with same prefix
- Otherwise: Creates plain new line

### Image Upload

1. User clicks image button
2. Hidden file input opens
3. Image uploaded to `/api/upload-image`
4. Server saves to `images/` directory
5. Org link inserted: `[[file:images/filename.jpg]]`

## View Page

Renders notes as clean, readable HTML with:
- Serif font for body text
- Proper heading hierarchy
- Nested list indentation
- Image display
- Code block highlighting
- Table formatting

## Note List

- Shows all notes sorted by date (newest first)
- Search filters by title, content, and tags
- Tag links filter to that tag
- "+" button creates new note

## File Naming Convention

Follows Denote standard:
```
YYYYMMDDTHHMMSS--slug-title__tag1_tag2.org
```

Example: `20250115T190342--camping-packing__camping_kit_packing.org`

## Data Storage

- Notes stored as plain `.org` files in the notes directory
- Images stored in `notes/images/` subdirectory
- No database - filesystem is the source of truth

## Development

### Building
```bash
cd /home/exedev/denote-web
go build -o /tmp/denote-srv ./cmd/srv
```

### Running
```bash
/tmp/denote-srv  # Uses default ~/org/notes
# or
/tmp/denote-srv -notes /path/to/notes -addr :8080
```

### Templates

Templates use Go's `html/template` with a base layout (`app.html`) and page-specific templates.

Custom template functions:
- `safeHTML` - Renders HTML without escaping
- `toJSON` - Converts value to JSON string

## Systemd Service

For persistent deployment:
```ini
[Unit]
Description=Denote Web Server
After=network.target

[Service]
Type=simple
User=exedev
WorkingDirectory=/home/exedev/denote-web
ExecStart=/home/exedev/denote-web/denote-srv
Restart=always

[Install]
WantedBy=multi-user.target
```
