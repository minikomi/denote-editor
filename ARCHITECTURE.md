# Denote Web Architecture & Decisions

This document details all features, architectural decisions, and implementation details for the Denote Web application - a mobile-friendly web interface for Denote org-mode notes.

## Table of Contents

1. [Overview](#overview)
2. [Technology Stack](#technology-stack)
3. [Architecture Decisions](#architecture-decisions)
4. [Server Components](#server-components)
5. [Org-Mode Parser](#org-mode-parser)
6. [Build Note (Web Research)](#build-note-web-research)
7. [Voice Notes](#voice-notes)
8. [Quick Todo](#quick-todo)
9. [Quick Event]
10. [Quick Meal](#quick-meal)(#quick-event)
11. [Editor Features](#editor-features)
12. [View Mode Features](#view-mode-features)
13. [TODO Tracking](#todo-tracking)
14. [API Endpoints](#api-endpoints)
15. [File Conventions](#file-conventions)
16. [PWA Features](#pwa-features)
17. [Versioning 15. [Versioning & Backup] Backup](#versioning--backup)
18. [Configuration](#configuration)
19. [Running the Server](#running-the-server)


---

## Overview

Denote Web provides a web interface for viewing and editing [Denote](https://protesilaos.com/emacs/denote) formatted org-mode notes. It's designed primarily for mobile use, with touch-friendly controls and a responsive layout.

**Key principles:**
- Filesystem is the source of truth (no database)
- Denote naming conventions preserved
- Mobile-first design
- Vanilla JavaScript (no framework dependencies)
- Single binary deployment

---

## Technology Stack

| Component | Technology | Rationale |
|-----------|------------|----------|
| Backend | Go | Single binary, fast, good stdlib |
| Frontend | Vanilla JS/CSS | No build step, fast loading, simple |
| Storage | Filesystem (.org files) | Syncthing-compatible, Emacs-compatible |
| Templates | Go html/template | Built-in, secure by default |
| Images | Go image package | Automatic resizing, no external deps |

---

## Architecture Decisions

### AD-1: No Database

**Decision:** Store notes as plain `.org` files on the filesystem.

**Rationale:**
- Notes can be synced with Syncthing to other devices
- Compatible with Emacs/Denote for desktop editing
- Simple backup (just copy files)
- Git-friendly

**Trade-offs:**
- Must reload all notes into memory on startup
- Search is in-memory (fine for hundreds of notes)
- No full-text indexing

### AD-2: Mobile-First Touch Handling

**Decision:** Custom touch event handling to prevent keyboard dismissal.

**Rationale:** When tapping toolbar buttons, mobile browsers dismiss the keyboard. We prevent this with:

```javascript
toolbar.addEventListener('touchstart', (e) => {
    if (btn) {
        e.preventDefault(); // Prevents focus change
        touchedBtn = btn;
    }
}, { passive: false });
```

**Trade-offs:**
- More complex event handling
- Must manually trigger click actions on touchend

### AD-3: CodeMirror 6 Editor with Plain-Textarea Fallback

**Decision:** Use CodeMirror 6 as the primary editor for the note body, with a
plain `<textarea>` fallback available for Android (and other touch devices)
where the native keyboard's autocorrect, swipe typing, and IME composition
behave poorly against a contenteditable surface.

**Why CodeMirror:**
- Full org-mode syntax highlighting via @orgajs/cm-lang (Lezer grammar)
- Strong keymap, undo/redo, and indentation support

**Syntax highlighting:** Uses @orgajs/cm-lang which provides a complete
org-mode Lezer grammar for the editor: headings, TODOs, priorities,
tags, bold, italic, code, verbatim, strikethrough, underline, links,
blocks, and lists. Previously used a custom minimal Lezer grammar
(orgSubsetParser.js) that only recognized 7 line-level node types.
The @orgajs grammar provides proper inline syntax token coloring.
- Active maintenance and good docs

**Why the fallback exists:**
- CodeMirror 6's contenteditable surface ships with
  `spellcheck="false"`, `autocorrect="off"`, `autocapitalize="off"`. Without
  overrides, Gboard / SwiftKey do not show autocorrect suggestions, swipe
  typing, or sentence capitalization.
- Even with overrides (`EditorView.contentAttributes.of(...)`), IME
  composition, predictive autocorrect, and chip selection can still feel
  inconsistent on Android compared to a native `<textarea>`.
- The plain-textarea fallback uses the same save pipeline as CM, preserves
  line breaks exactly, and does not reformat or strip Markdown/org syntax.

**How the fallback is enabled:**
- `localStorage["denote-editor.usePlainMobileEditor"]` controls the mode.
- On first load, the page defaults to plain-text mode on Android touch
  devices, and to CodeMirror everywhere else.
- A side-menu item labelled "Editor: Code" / "Editor: Plain" lets the user
  switch modes at any time. The choice is persisted.

**Mobile-friendly text-input attributes applied to both editors:**
- `spellcheck="true"`
- `autocorrect="on"`
- `autocapitalize="sentences"`
- `inputmode="text"`
- `data-gramm="false"` (suppress Grammarly shadow hosts)
- `data-enable-grammarly="false"`

**Trade-offs:**
- The plain-textarea mode disables CM-only features (tables, fold gutter,
  smart enter, long-press gestures). Link insertion and undo/redo remain.
- Switching between modes reloads the page to keep the implementation simple.

### AD-4: Self-Contained Templates

**Decision:** Each page template includes its own CSS/JS (externalized to files).

**Rationale:**
- Pages can be cached independently
- No global CSS conflicts
- Easier to modify individual pages

**Trade-offs:**
- Some CSS duplication across pages
- Larger individual page sizes

### AD-5: Image Resizing Server-Side

**Decision:** Resize images to max 1200px on serving, 1200px on upload.

**Rationale:**
- Faster page loads on mobile
- Reduced bandwidth usage
- Original preserved for desktop/Emacs

**Implementation:**
- Upload: Resize to max 1200px, convert to JPEG (85% quality)
- Serve: Resize to max 1200px, cache in `/tmp/denote-image-cache/`
- Cache key = hash(path + modtime)

### AD-6: Local Versioning

**Decision:** Copy note to `.stversions/` before each save.

**Rationale:**
- Compatible with Syncthing versioning
- Easy recovery from accidents
- No external version control needed

**Implementation:**
- On save, copy current file to `.stversions/notes/filename~YYYYMMDD-HHMMSS.org`
- API to list/view/restore versions

---

## Server Components

### Directory Structure

```
denote-web/
├── cmd/srv/main.go          # Entry point, flags
├── srv/
│   ├── server.go            # HTTP handlers, routing
│   ├── server_test.go       # Tests
│   ├── org/
│   │   └── parser.go        # Org-mode parser
│   ├── templates/           # Go templates
│   │   ├── app.html         # Base layout
│   │   ├── index.html       # Note list
│   │   ├── view.html        # View note
│   │   ├── edit.html        # Edit note
│   │   ├── new.html         # Create note
│   │   ├── capture.html     # Quick capture
│   │   ├── share.html       # Web Share Target
│   │   └── journal.html     # Journal (unused)
│   └── static/
│       ├── css/             # Page-specific styles
│       ├── js/              # Page-specific scripts
│       ├── icons/           # PWA icons
│       ├── manifest.json    # PWA manifest
│       └── sw.js            # Service worker
└── denote-srv               # Built binary
```

### Server Struct

```go
type Server struct {
    NotesDir     string    // Path to notes directory
    TemplatesDir string    // Path to templates
    StaticDir    string    // Path to static files
    notes        []*org.Note // In-memory note cache
}
```

**Note caching:** All notes are loaded into memory on startup and after each modification. This enables fast search without a database.

### Template Functions

| Function | Purpose |
|----------|--------|
| `safeHTML` | Render HTML without escaping |
| `join` | Join slice with separator |
| `toJSON`, `json` | Marshal to JSON |
| `lower` | Lowercase string |

---

## Org-Mode Parser

Location: `srv/org/parser.go`

### Supported Syntax

| Syntax | Example | HTML Output |
|--------|---------|-------------|
| Headings | `* H1`, `** H2` | `<details><summary><h1>` (folding) |
| TODO headings | `* TODO Task` | `<span class="org-todo">TODO</span>` badge |
| DONE headings | `* DONE Task` | `<span class="org-done">DONE</span>` + strikethrough |
| Priority | `* TODO [#A] Task` | `<span class="org-priority-a">[#A]</span>` badge |
| Checkboxes | `- [ ] item`, `- [X] done` | `<span class="org-checkbox">☐/☑</span>` |
| Unordered lists | `- item`, `+ item` | `<ul><li>` with nesting |
| Ordered lists | `1. item` | `<ol><li>` |
| Bold | `*text*` | `<strong>` |
| Italic | `/text/` | `<em>` |
| Underline | `_text_` | `<u>` |
| Strikethrough | `+text+` | `<s>` |
| Code | `~text~` | `<code>` (verbatim) |
| Verbatim | `=text=` | `<code>` (verbatim) |
| Links | `[[url][label]]` | `<a href>` |
| Internal links | `[[denote:ID]]` | `<a href="/note/ID">` |
| Images | `[[file:images/x.jpg]]` | `<img>` |
| Audio | `[[file:audio/x.webm]]` | `<audio controls>` |
| Video | `[[file:video/x.mp4]]` | `<video controls>` |
| Attachments | `attachment:file.pdf` | Various media tags |
| CAPTION | `#+CAPTION: text`\n`[[attachment:img.jpg]]` | Uses caption as alt text for following image |
| Code blocks | `#+begin_src lang`...`#+end_src` | `<pre><code class="language-lang">` (with highlight.js) |
| Tables | `\| col1 \| col2 \|` | `<table>` with headers |
| Properties | `:PROPERTIES:` drawer | Collapsible badges |
| HTML export | `#+begin_export html` | Raw HTML passthrough |
| LLM User | `#+begin_user`...`#+end_user` | `<div class="llm-user">` styled block |
| LLM Assistant | `#+begin_assistant`...`#+end_assistant` | `<div class="llm-assistant">` styled block |
| LLM Tool | `#+begin_tool name args`...`#+end_tool` | Collapsible `<details>` with tool output |
| Quote | `#+begin_quote`...`#+end_quote` | `<blockquote class="org-quote">` styled block |

### Emphasis Boundary Rules

Follows the Org mode spec (12.2 Emphasis and Monospace):

**Boundary requirements:**
- Opening marker must be preceded by: start of line, whitespace, or `-({'"\{`
- Closing marker must be followed by: end of line, whitespace, or `-.,:!?;'")\}\]`
- Content cannot start or end with whitespace

**Examples:**
- `*bold*` → **bold** (standard case)
- `path/to/file` → no italic (no boundary)
- `snake_case` → no underline (no boundary)
- `2*3*4` → no bold (no boundary)
- `~user/variable~` → code with slash preserved (code/verbatim is not processed for other markup)

### Heading Folding

**Decision:** Render headings as `<details>` elements for native folding.

**Implementation:**
```html
<details class="org-fold org-fold-2" open>
  <summary class="org-fold-summary"><h2>Heading</h2></summary>
  <!-- content -->
</details>
```

### Nested Lists

**Implementation:** Track list indentation with a stack.

```go
var listStack []int // stack of indent levels

// When indent increases: open new <ul> inside current <li>
// When indent decreases: close lists back to appropriate level
// Same indent: close </li>, open new <li>
```

### Table Header Detection

**Rule:** First row before `|---+---|` separator is treated as `<th>` header row.

**Mobile:** Tables are horizontally scrollable to prevent text wrapping in cells.

### Property Drawer Rendering

**Display:** Properties shown as collapsible badges after heading.
- Internal properties (`ID`, `CUSTOM_ID`) are hidden
- Other properties shown as `KEY: value` badges

### Attachment Resolution

**Org-mode stores attachments in:** `.attach/XX/UUID-without-XX/filename`

Where `XX` is the first 2 characters of the org ID.

**Implementation:** Track `currentOrgID` while parsing, use it to resolve `attachment:` links to full paths.

### CAPTION Directive

**Syntax:** `#+CAPTION: <caption text>`

**Behavior:** The CAPTION directive sets alt text for the immediately following image. If the next line is not an image, the caption is discarded.

**Examples:**
```org
#+CAPTION: A beautiful sunset
attachment:sunset.jpg

#+CAPTION: My cat sleeping
[[attachment:cat.png]]
```

**Implementation:** While parsing, `#+CAPTION:` is captured and stored in `pendingCaption`. When an image is encountered, the pending caption is used as the alt text and then cleared. The caption is also cleared when other elements (headings, lists, tables, etc.) are encountered.

**Note:** CAPTION is only applied to images (jpg, jpeg, png, gif, webp, svg), not other media types.

---

## Build Note (Web Research)

### Overview

The `/build-note` page allows users to research a topic using Kagi FastGPT and build a note from the results.

### Flow

1. User enters a topic (e.g., "Japanese woodworking joints")
2. Topic is sent to Kagi FastGPT API
3. Results displayed with:
   - Formatted answer with citations
   - List of source links
4. User can ask follow-up questions to expand research
5. "+ More" button to get additional details
6. Save button creates a Denote note with all research compiled

### Technical Details

- **API**: Kagi FastGPT (`/api/kagi-fastgpt`)
- **Auth**: Kagi API key via `KAGI_API_KEY` env var, `~/.authinfo` (`machine kagi.com ... password <key>`), or `~/.config/shelley/secrets.env`
- **Output**: Answers with citation markers 【1】【2】 and references array
- **Conversion**: Citations stripped, markdown bold converted to org-mode bold
- **Sources**: Compiled into org-mode links section

### Files

- `srv/templates/build-note.html` - Page template
- `srv/static/css/build-note.css` - Styles
- `srv/static/js/build-note.js` - Client logic
- `srv/server.go` - `HandleBuildNotePage`, `HandleKagiFastGPT`

---

## Voice Notes

### Overview

The `/voice` page allows recording voice memos that are automatically transcribed and summarized into notes.

### Flow

1. **Record** - User taps record button, speaks into microphone
2. **Stop** - User taps stop, audio is saved
3. **Process** - Audio is uploaded, transcribed, and summarized
4. **Review** - User sees transcript, summary, suggested title/tags
5. **Save** - Creates new note with optional embedded audio

### Technical Details

**Recording:**
- Uses MediaRecorder API (WebM/Opus or MP4/AAC depending on browser)
- Audio stored in `~/org/notes/audio/`

**Transcription:**
- Uses OpenRouter API with `openai/gpt-audio-mini` model
- Converts WebM to MP3 using ffmpeg (GPT Audio only supports wav/mp3)
- Returns raw transcript

**Summarization:**
- Uses OpenRouter API with `moonshotai/kimi-k2.5` model
- Cleans up filler words, fixes grammar
- Structures content into paragraphs/bullets

**Title/Tags:**
- AI suggests title and tags based on content
- User can edit before saving

### Editor Integration

The **Summarize** button in the editor overflow menu uses the same API to clean up/summarize existing note content.

## Quick Event

### Overview

The `/quick-event` page provides a super-fast way to log timestamped events to today's daily journal. It's designed for rapid capture throughout the day — type what happened, press Enter, and it's logged with an active org timestamp.

### Format

Each event is appended as a level-2 heading at the end of today's journal with an active org timestamp:

```
** Sen woke early
   <2026-06-25 Thu 05:00>

** First okayu attempt
   <2026-06-25 Thu 10:20>
```

The event is simply added at the end of the file. The active timestamp (`<YYYY-MM-DD Day HH:MM>`) makes events visible in Emacs org-agenda without SCHEDULED/DEADLINE semantics.

### Flow

1. **Type** - Enter what happened
2. **Preview** - See the org-formatted entry (text + timestamp)
3. **Log it** - Press Enter or tap the button
4. **Repeat** - Input clears, stays ready for next event

### Technical Details

**Files:**
- `srv/templates/quick-event.html` - Minimal single-input UI
- `srv/static/css/quick-event.css` - Light/dark mode styles
- `srv/static/js/quick-event.js` - Live preview, submission, toast feedback
- `srv/server.go` - `HandleQuickEventPage`, `HandleQuickEvent`, `formatEventBlock`, `appendEventToJournal`

**API Endpoints:**
- `GET /quick-event` - Renders the entry page
- `POST /quick-event` - Accepts `{"text":"..."}`, appends to today's journal

**Journal File Convention:**
- Same as journal feature: Denote naming convention with `__journal` tag
- Today's journal is found by matching date prefix in identifier + `journal` tag

**Event Appending Logic:**
- Appends the formatted level-2 heading at the end of the file
- Calls `s.reloadNotes()` to refresh the in-memory cache

**Timestamp Generation:**
- Uses Go `time.Now()` and formats as `<YYYY-MM-DD Mon HH:MM>`
- No SCHEDULED or DEADLINE — pure active timestamps for agenda visibility

---


## Quick Meal

### Overview

The `/quick-meal` page provides fast food/meal logging with optional photo capture and AI-powered calorie estimation. It appends timestamped entries with `:CALORIES:` property drawer to today's journal.

### Format

Each meal is appended as a level-2 heading at the end of today's journal:

```
** blue bottle latte
   :PROPERTIES:
   :CALORIES: 190
   :END:
   <2026-07-01 Wed 08:15>
   [[file:images/20260701-latte.jpg]]
   medium latte, whole milk
```

### Flow

1. **Photo** (optional) - Snap a picture of the food/drink
2. **Name it** - Type what you ate (optional if photo + AI estimate)
3. **Describe** - Optional notes (quantity, brand, etc.)
4. **Estimate** - Tap the button to get AI calorie estimate via OpenRouter function calling
5. **Log it** - Saves to today's journal with timestamp, photo, and calorie data

### Technical Details

**Calorie Estimation:** Uses OpenRouter with `google/gemini-3-flash-preview` via function calling. The model returns structured JSON: `{food_name, calories, confidence, explanation}`. Works with text descriptions and/or food photos (vision).

**API Endpoints:**
- `GET /quick-meal` - Renders the meal logging page
- `POST /quick-meal` - Accepts `{text, description, imagePath, calories, foodName}`, appends to journal
- `POST /api/estimate-calorie` - Accepts `{description, imagePath}`, returns `CalorieEstimate`

**Files:**
- `srv/templates/quick-meal.html` - Photo + text input UI
- `srv/static/css/quick-meal.css` - Light/dark mode styles
- `srv/static/js/quick-meal.js` - Photo upload, calorie estimation, submission
- `srv/server.go` - `HandleQuickMealPage`, `HandleQuickMeal`, `HandleEstimateCalorie`, `formatMealBlock`
- `srv/openrouter.go` - `CalorieEstimate` struct, `EstimateCaloriesFromDescription()`, `EstimateCaloriesFromImage()`

### Calorie Data Structures

```go
type CalorieEstimate struct {
    FoodName    string `json:"food_name"`
    Calories    int    `json:"calories"`
    Confidence  string `json:"confidence"` // "low", "medium", "high"
    Explanation string `json:"explanation"`
}
```

## Quick Todo

### Overview

The `/quick-todo` page provides a fast way to add TODO items to a general todo list with automatic date/time parsing using AI.

### Flow

1. **Input** - User enters todo text or records voice memo
2. **Process** - Text is sent to AI for processing
3. **Preview** - User sees the formatted org-mode output with schedule/deadline
4. **Add** - Content is appended to the general todo note (ID: 20260224T182823)

### Technical Details

**Input Modes:**
- **Text mode** - User types or pastes todo text
- **Voice mode** - Records audio, transcribes using `openai/gpt-audio-mini`, then processes text

**AI Processing:**
- Uses OpenRouter API with `google/gemini-3-flash-preview` model for fast, accurate date parsing
- Explicit prompt ensures proper org-mode formatting:
  - `** TODO <task>` - Todo heading
  - `SCHEDULED: <YYYY-MM-DD Day HH:MM>` - For appointments/meetings
  - `DEADLINE: <YYYY-MM-DD Day>` - For due dates
- Converts relative time references (tomorrow, next Friday, in 3 days, etc.) to proper org-mode dates
- Includes current date/time in prompt for reference

**Files:**
- `srv/templates/quick-todo.html` - Page template
- `srv/static/css/quick-todo.css` - Mobile-first styles
- `srv/static/js/quick-todo.js` - Client-side logic
- `srv/server.go` - `HandleQuickTodoPage`, `HandleProcessTodo`, `HandleAppendNote`
- `srv/openrouter.go` - `ProcessTodoText` function

**API Endpoints:**
- `GET /quick-todo` - Quick todo entry page
- `POST /api/process-todo` - Process todo text with AI to add schedule/deadline
- `POST /note/{id}/append` - Append content to existing note

**Integration:**
- Quick todo button added to main page FAB (floating action buttons)
- Appends to note ID 20260224T182823 (general todo note)
- Preserves frontmatter, only appends content to body


---

## Editor Features

### Bottom Toolbar (Mobile-First)

The editor toolbar is fixed at the bottom of the screen for easier thumb access on mobile devices.

**Main toolbar buttons:**
| Button | Action |
|--------|--------|
| H | Heading - convert line to `*` heading |
| • | List - convert line to `- ` list |
| 🔗 | Link - insert org link |
| 🖼 | Image - upload and insert (supports multiple files, shows placeholder during upload) |
| ← | Dedent - remove indentation |
| → | Indent - add indentation |
| ↩ | Undo |
| ▼ | Cycle fold state |
| ⋯ | More - show overflow menu |

**Overflow menu (tap ⋯):**
| Button | Action |
|--------|--------|
| ☐ TODO | Cycle TODO state (see below) |
| ↪ Redo | Redo last undo |
| ⊞ Table | Insert table |
| ▲ Move up | Move block up |
| ▼ Move down | Move block down |
| ⚙ Properties | Edit note metadata |
| 🖼 Images | Toggle image previews |
| 🕒 History | Version history |

### Hero Image

The editor header includes a **Hero Image** section for adding a featured image to the note. This image appears on the index page card when browsing notes.

- **Add** - Click the "Add Hero Image" button to upload an image
- **Change** - Upload a new image to replace the existing hero
- **Remove** - Click the ✕ button to remove the hero image

The hero image is stored in the note's frontmatter as `#+HERO_IMAGE: /images/filename.jpg`

### Autosave and Attachment Finalization

- Saves are serialized: edits or upload completions that occur during a save are queued for a subsequent save rather than sent concurrently.
- A successful save only rewrites the temporary attachment links included in that request. This prevents one upload's save response from prematurely changing links for other uploads still in flight.
- The server also recovers `images/` or `audio/` links whose files are still stranded in the corresponding temporary directory.

### TODO Cycle Button

The ☐ TODO button in the overflow menu cycles through TODO states on the current line:

**For headings:**
```
* Heading → * TODO Heading → * DOING Heading → * DONE Heading → * Heading
```

**For list items:**
```
- item → - [ ] item → - [X] item → - item
```

**Design notes:**
- Menu stays open after pressing, allowing rapid cycling
- Cursor stays on the same line after each cycle
- Works on both headings and list items

### Timestamp Features

The editor provides two ways to work with org-mode timestamps (`<YYYY-MM-DD Day>` or `<YYYY-MM-DD Day HH:MM>`):

**1. Insert Timestamp Button (🕐)**
- Located in the main toolbar, inserts current timestamp at cursor position
- Format: `<YYYY-MM-DD Day HH:MM>` using local time
- Handler defined as `insertEditorTimestamp()` in `srv/static/js/codemirror-edit.js`

**2. Long-Press Timestamp Editing**
- On mobile, long-pressing a line containing an active timestamp opens an edit modal
- Detected via `TIMESTAMP_RE` regex in `srv/static/js/editor-demo/mobileGestures.js`
- Callback `onLongPressTimestamp` wired in `codemirror-edit.js` triggers `showEditorTimestampModal()`
- Modal provides date/time inputs, Save (updates timestamp in editor), Remove (deletes timestamp), and Cancel
- Uses the same CodeMirror `view.dispatch()` pattern for in-place editing
- CSS for timestamp modal defined in `srv/static/css/edit.css` (`.ts-modal-overlay`, `.ts-modal`, etc.)

**Implementation files:**
- `srv/static/js/codemirror-edit.js` - `insertEditorTimestamp()`, `showEditorTimestampModal()`, toolbar binding
- `srv/static/js/editor-demo/mobileGestures.js` - Gesture detection for timestamp lines

### Swipe Gestures


| Gesture | Action |
|---------|--------|
| Swipe right from left edge | Go back to note list |
| Swipe left/right on header | Dedent/indent header |

### Virtual Keyboard Handling

**Problem:** On mobile, the virtual keyboard can cover the bottom toolbar.

**Solution:**
1. Viewport meta includes `interactive-widget=resizes-content` - tells Android/Chrome to resize the viewport when keyboard opens
2. CSS uses `100dvh` (dynamic viewport height) which adjusts for keyboard
3. JavaScript fallback using `visualViewport` API for older browsers that don't support the above

### Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `,h` | Insert header (matches nearest level) |
| `,l` | Insert list item (matches indent) |
| `,t` | Insert table (uses words on line as headers) |
| `,d` | Open link modal (denote/internal links) |
| `,s` | Insert source/example block |
| `Tab` | Indent line |
| `Shift+Tab` | Dedent line |
| `Enter` | Smart newline (continues lists, exits on empty) |

### Header Folding (Editor)

**Three-state cycle:**
1. All top-level headers folded
2. Top-level open, second-level folded
3. All open

**State preservation:** When re-rendering (e.g., after indent), fold state is saved by header text content and restored.

### Block Moving

**Headers:** Move header + all content until next same-or-higher level.

**Lists:** Move item + all deeper-indented children.

### Auto-Save

- Debounced 1-second delay after changes
- Status indicator: 🟢 saved, 🟡 saving

### Link Handling

**Plain Text Links:**
- Links displayed as plain text: `[[url][description]]`
- No rich rendering or syntax highlighting - avoids contenteditable issues
- User can directly edit link syntax
- Link button detects if cursor is inside a `[[...]]` pattern

**Link Button Behavior:**
- If cursor is inside a link: opens modal to edit that link
- If cursor is not in a link: opens modal to create new link
- Delete button in modal removes the link, keeping its description text

**Link Modal:**
- Two tabs: Page (internal denote links) and URL (external links)
- Page tab shows search results with "Create new page" always available
- Pressing Enter in search creates new page if no selection

**Pasted HTML Links:**
- When HTML is pasted (from web pages, mobile keyboards that auto-linkify, etc.), browsers may insert `<a>` elements
- `getPlainText()` converts `<a>` elements to org-mode format:
  - If description equals URL: saves as raw URL (e.g., `https://example.com`)
  - If description differs: saves as org link (e.g., `[[https://example.com][Example]]`)
- Other pasted HTML elements have their text content extracted

### Table Block Rendering (Editor)

**Architecture:** Tables use a **stub system** to maintain perfect cursor alignment:

1. **On load:** `contentToStubs()` replaces real table lines with short stubs (`|!T0R0!|`, `|!T0R1!|`, etc.) in the textarea. Real data is stored in `tableStore` (JS Map).
2. **Spacer layer** (`table-block-spacer`): Contains stub line `<div>`s (invisible via `visibility:hidden`). Since stubs are ~10 chars, they never wrap — height matches textarea exactly.
3. **Rendered layer** (`table-block-rendered`): HTML `<table>` absolutely positioned over spacer, using real data from `tableStore` via `getRealLine()`.
4. **On save:** `stubsToContent()` replaces stubs back to real table data before sending to server.

**Why stubs?** The textarea uses `white-space: pre-wrap`, so long table lines wrap and take extra vertical space. The overlay renders tables compactly. This height mismatch causes the native caret to drift for all content after tables. Stubs solve this: each stub is one short non-wrapping line in both textarea and overlay, so heights always match (0px difference).

**Table detection:** `findTableRegions()` identifies contiguous table lines (matching `^\s*\|.*\|\s*$`, which includes stubs), excluding lines inside org blocks. `renderTableBlockHTML()` uses `getRealLine()` to get actual data from the store for rendering.

**Interaction:**
- Tapping a rendered table opens the modal table editor
- Horizontal swipe scrolls the table (tap vs swipe detected via touch distance threshold)
- All table toolbar actions redirect to modal editor when cursor is on a stub
- Enter key on a stub line opens the table editor

**Stub Protection (`beforeinput` handler):**
- Backspace at start of a line following a stub is blocked (prevents merge into stub)
- Delete at end of a line preceding a stub is blocked (prevents merge into stub)
- Any deletion or typing within a stub line is blocked
- Typing on a stub line opens the table editor instead
- Selections spanning stub lines cannot be deleted
- Without this, merged lines corrupt stub patterns and raw stub text leaks into view

### Visual Table Editor Modal

**Features:**
- Grid of `<input>` elements for cell editing
- Add/remove row/column buttons
- Move row/column buttons (↑↓←→)
- Auto-align columns with spaces on save
- Keyboard navigation: Tab moves between cells, Enter moves to next row

---

## View Mode Features

### Heading Folding

Native `<details>` folding with open-by-default.

### Backlinks

Uses `rg` (ripgrep) to find notes linking to the current note:
```go
pattern := `\[\[denote:` + targetID + `\]`
cmd := exec.Command("rg", "-l", pattern, s.NotesDir)
```

### Image Display

- Served resized (max 1200px) for fast mobile loading
- Cached in `/tmp/denote-image-cache/`
- Original preserved in notes directory
- Consecutive standalone org image links (rendered as image-only paragraphs) are grouped client-side into `.org-image-grid` galleries, including inside folded headings/details
- Gallery modal uses a two-image buffer, decodes the incoming full-size image before sliding it in, and preloads adjacent images to avoid stale-frame/fade-in artifacts during swipes

### Maps Embedding

**Google Maps short links** (`maps.app.goo.gl`) are detected and rendered as:
- Clickable link to open in Google Maps
- Loading placeholder for potential embed

---

## TODO Tracking

### Supported TODO Keywords

| Keyword | Rendering | Description |
|---------|-----------|-------------|
| `TODO` | Red badge | Open task |
| `DOING` | Orange badge | In progress (sorted first on /todos) |
| `DONE` | Green badge + strikethrough | Completed task |
| `WAITING` | Yellow badge | Blocked/waiting |
| `NEXT` | Blue badge | Next action |
| `STARTED` | Blue badge | In progress |
| `CANCELLED` | Gray badge + strikethrough | Cancelled task |

### Priority Cookies

Priorities `[#A]`, `[#B]`, `[#C]` are displayed as colored badges:
- `[#A]` - Red (high priority)
- `[#B]` - Yellow (medium priority)
- `[#C]` - Green (low priority)

### Checkbox Lists

Org-mode checkboxes are rendered with Unicode symbols:
- `- [ ]` → ☐ (unchecked)
- `- [X]` → ☑ (checked, with strikethrough)
- `- [-]` → ◐ (partial, for parent items)

### Todos Page (`/todos`)

Aggregated view of all TODOs across all notes:
- Shows heading TODOs and checkbox items
- Filter: Open only (default) or All
- **DOING items always appear first**, then sorted by priority (A > B > C > none)
- Click to navigate to source note
- Counts: open vs completed

### Data Structures

```go
type TodoItem struct {
    NoteID     string // Source note identifier
    NoteTitle  string // Source note title
    State      string // TODO, DONE, WAITING, etc.
    Priority   string // A, B, C or empty
    Text       string // The heading/item text
    LineNumber int    // For linking/editing
    IsCheckbox bool   // True if checkbox vs heading
    IsChecked  bool   // For checkboxes: [X] vs [ ]
}
```

---

## Agenda Page (`/agenda`)

Org-super-agenda style proximity-based section view. URL: `GET /agenda?range=week|month|all`

### Section Buckets

Items are grouped into ordered sections by their date proximity to today:

| Section | Bucket | Style | Shows completed?
|---------|--------|-------|-----------------
| Overdue | Past deadlines & past scheduled (same week) | Red header | No (clutter)
| Today | Scheduled/Deadline matches today | Yellow header | Yes
| Tomorrow | Scheduled/Deadline matches tomorrow | Yellow header | Yes
| This Week | Mon-Sun of current week | Green header | Yes
| Next Week | Mon-Sun of next week | Green header | Yes
| This Month | Rest of current month | Blue header | Yes
| Future | Beyond this month (up to range limit) | Purple header | Yes
| Unscheduled | TODOs without SCHEDULED or DEADLINE | Gray header | No (clutter)

**Range parameter** controls how far Future extends:
- `week` (default): 7 days
- `month`: 30 days
- `all`: 10 years out

### Now Bar

In the **Today** section, a pulsing "Now — HH:MM" marker is inserted among time-ordered items:
- Items without time (all-day) appear first
- Timed items sorted ascending by time
- The now bar is placed before the first item with time >= current time
- If all items are in the past, it appears at the bottom
- Red dot + gradient line styling, with a CSS pulsing animation

### Completed Item Filtering

**Hidden from** Overdue and Unscheduled sections (past clutter).
**Visible in** Today, Tomorrow, This Week, Next Week, This Month, Future (future planning context).

Completed items are displayed with strikethrough (`.agenda-label-done` class).

### Data Structures

```go
type AgendaItem struct {
    org.TodoItem
    IsDeadline  bool   // true = deadline, false = scheduled
    DateStr     string // formatted date string e.g. "Jun 25"
    TimeStr     string // time if present e.g. "14:00"
    Distance    string // relative label e.g. "3 days away", "Due today"
    IsNowMarker bool   // true = this is the "now" indicator row
}

type AgendaSection struct {
    Title    string       // e.g. "Overdue", "Today", "This Week"
    Subtitle string       // date range subtitle e.g. "Mon Jun 22 — Sun Jun 28"
    Key      string       // section key for CSS styling
    Count    int          // number of items
    Items    []AgendaItem // items in this section
}
```

### Inline Toggle

Each item row has a toggle button (cycling TODO→DONE or checkbox ☐→☑).
The toggle calls `POST /api/note/{id}/toggle-todo` with `{line, checkbox}` JSON.
On success, the button state and strikethrough update in-place.
A loading class prevents double-taps.

### Row Layout (CSS Grid)

| Cell | Column | Note
|------|--------|------
| `.agenda-cell-state` | 52px | Toggle button
| `.agenda-cell-text` | 1fr | Title + priority badge + edit link
| `.agenda-cell-note` | auto | Source note title (hidden < 540px)
| `.agenda-cell-icon` | 26px | 📅 (scheduled) / ⏰ (deadline)
| `.agenda-cell-when` | auto | Distance label with colored background

---

## API Endpoints

### Page Routes

| Method | Path | Handler | Description |
|--------|------|---------|-------------|
| GET | `/` | HandleList | Note list with search/filter |
| GET | `/note/{id}` | HandleView | View rendered note |
| GET | `/note/{id}/edit` | HandleEdit | Edit note |
| GET | `/new` | HandleNew | Create note form |
| GET | `/journal` | HandleJournal | Auto-create/open today's journal |
| GET | `/capture` | HandleCapturePage | Quick capture form |
| GET | `/todos` | HandleTodos | Aggregated TODO list view |
| GET | `/share` | HandleShare | Web Share Target |
| GET | `/voice` | HandleVoicePage | Voice recording page |
| GET | `/research` | HandleResearchPage | Research your notes (LLM chat) |
| GET | `/build-note` | HandleBuildNotePage | Build note from web research |
| GET | `/quick-todo` | HandleQuickTodoPage | Quick todo entry page |
| GET | `/quick-event` | HandleQuickEventPage | Quick event entry page |

| GET | `/quick-meal` | HandleQuickMealPage | Quick meal logging page |
| POST | `/quick-meal` | HandleQuickMeal | Log meal to journal |
| POST | `/quick-event` | HandleQuickEvent | Log event to journal |

### Data Routes

| Method | Path | Handler | Description |
|--------|------|---------|-------------|
| POST | `/note/{id}/save` | HandleSave | Save note changes |
| POST | `/note/{id}/append` | HandleAppendNote | Append content to note |
| POST | `/new` | HandleCreateNote | Create new note |
| POST | `/quick-journal` | HandleQuickJournal | Create/update journal |
| POST | `/quick-capture` | HandleQuickCapture | Quick capture note |
| POST | `/reload` | HandleReload | Reload notes cache |

### API Routes

| Method | Path | Handler | Description |
|--------|------|---------|-------------|
| GET | `/api/search` | HandleAPISearch | Search notes (JSON) |
| GET | `/api/tags` | HandleAPITags | Get all tags (JSON) |
| GET | `/api/todos` | HandleAPITodos | Get all TODOs (JSON) |
| GET | `/api/note/{id}/versions` | HandleListVersions | List note versions |
| GET | `/api/note/{id}/version/{ts}` | HandleGetVersion | Get version content |
| POST | `/api/note/{id}/restore/{ts}` | HandleRestoreVersion | Restore version |
| POST | `/api/upload-image` | HandleUploadImage | Upload image (to tmp-photos/, moved to images/ on post) |
| POST | `/api/upload-audio` | HandleUploadAudio | Upload audio file |
| POST | `/api/transcribe` | HandleTranscribe | Transcribe audio (OpenRouter) |
| POST | `/api/summarize` | HandleSummarize | Summarize text (OpenRouter) |
| POST | `/api/process-todo` | HandleProcessTodo | Process todo with AI for date parsing |
| POST | `/api/estimate-calorie` | HandleEstimateCalorie | Estimate calories via AI |
| POST | `/api/suggest-title-tags` | HandleSuggestTitleTags | AI title/tag suggestion |
| GET | `/api/maps-embed` | HandleMapsEmbed | Resolve maps URL |
| GET | `/api/kagi-summarize` | HandleKagiSummarize | Summarize URL via Kagi |
| POST | `/api/kagi-fastgpt` | HandleKagiFastGPT | Web research via Kagi FastGPT |
| POST | `/api/research` | HandleResearchAPI | Research notes with LLM |

### Static Routes

| Path | Description |
|------|-------------|
| `/static/*` | CSS, JS assets |
| `/images/*` | Note images (auto-resized) |
| `/.attach/*` | Org attachments (auto-resized) |
| `/audio/*` | Audio files |
| `/sw.js` | Service worker |
| `/manifest.json` | PWA manifest |

---

## Note List Behavior

### Default Sort Order

Notes are sorted by **file modification time** (most recently updated first), not by creation date.

**Rationale:** Users typically want to see notes they've been working on recently, not necessarily the newest notes.

### Search & Filter

When searching or filtering by tag:
- Results maintain the modification time order
- All search terms must match (AND logic)
- Searches title, content, and tags

### Tag Filter

Clicking a tag badge filters to notes with that tag. The `?tag=` parameter can be combined with `?q=` for search within a tag.

### Card Display with Hero Images

Notes are displayed as blog-style cards on the index page. Cards show:
- **Hero image** (if `#+HERO_IMAGE:` is set in frontmatter)
- **Title** (prominent heading)
- **Date** and **tags**
- **Snippet** (for body search matches)

The hero image appears at the top of the card with a 140px height and object-fit cover. Cards have rounded corners and subtle shadows on hover.

---

## File Conventions

### Denote Filename Format

```
YYYYMMDDTHHMMSS--slug-title__tag1_tag2.org
```

**Example:** `20250115T190342--camping-packing__camping_kit_packing.org`

**Components:**
- `YYYYMMDDTHHMMSS` - Identifier (creation timestamp)
- `--` - Separator
- `slug-title` - Slugified title
- `__` - Tags separator
- `tag1_tag2` - Underscore-separated tags

### Frontmatter Format

```org
#+title:      Note Title
#+date:       [2025-01-15 Wed 19:03]
#+filetags:   :tag1:tag2:
#+identifier: 20250115T190342
#+HERO_IMAGE: /images/20250115-photo.jpg
```

**Hero Image:** The `#+HERO_IMAGE:` frontmatter field specifies a hero image for blog-style card display on the index page. The value should be a path to an image in the notes directory (e.g., `/images/filename.jpg`). When set, the note card on the index page displays the image at the top. In the edit screen, users can add, change, or remove the hero image using the UI controls in the header area.

### Storage Locations

| Content | Location |
|---------|----------|
| Notes | `~/org/notes/*.org` |
| Images | `~/org/notes/images/` |
| Attachments | `~/org/.attach/XX/UUID/` |
| Versions | `~/org/.stversions/notes/` |
| Image cache | `/tmp/denote-image-cache/` |

---

## PWA Features

### Manifest

```json
{
  "name": "Denote",
  "short_name": "Denote",
  "start_url": "/",
  "display": "standalone",
  "id": "/",
  "scope": "/",
  "background_color": "#f5f3e8",
  "theme_color": "#2563eb",
  "icons": [
    { "src": "/static/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/static/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/static/icons/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ],
  "share_target": {
    "action": "/share",
    "method": "GET",
    "params": {
      "title": "title",
      "text": "text",
      "url": "url"
    }
  }
}
```

### Firefox Compatibility

Firefox is stricter than Chrome about PWA requirements. Key considerations:

1. **SW URL must be deterministic** — no cache-busting query params (`?v=...`) on the SW registration URL
2. **SW Content-Type** — must be `text/javascript` (Firefox is strict about MIME type checking)
3. **Cache headers** — SW and manifest should have `Cache-Control: no-cache, max-age=0`; icons need caching (`max-age=86400`), not `no-store` which blocks install
4. **X-Content-Type-Options: nosniff** — required on SW and manifest responses
5. **beforeinstallprompt** — Chrome-only event; Firefox uses its own menu-based install (Add to Home Screen)

### Service Worker Response Headers

| Resource | Content-Type | Cache-Control | X-Content-Type-Options |
|----------|-------------|---------------|------------------------|
| `/sw.js` | `text/javascript` | `no-cache, max-age=0` | `nosniff` |
| `/manifest.json` | `application/json` | `no-cache, max-age=0` | (none — Firefox compat) |
| Icons (`/static/icons/*`) | `image/png` | `max-age=86400` | `nosniff` |

### Service Worker

Minimal service worker for PWA install prompt. Does not cache (relies on server).
On localhost/dev hosts, the SW is unregistered to avoid conflicts.

### Web Share Target

The app can receive shared content from other apps:
- Text/URLs → Pre-filled capture form
- Images → Uploaded and attached to new note

---

## Versioning & Backup

### Automatic Versioning

On each save, the previous version is copied to:
```
~/org/.stversions/notes/{filename}~YYYYMMDD-HHMMSS.org
```

### Version API

**List versions:** `GET /api/note/{id}/versions`
```json
[{"timestamp": "20250130-154523", "date": "Jan 30, 2025 3:45 PM"}]
```

**Get version:** `GET /api/note/{id}/version/{timestamp}`
```json
{"content": "body content without frontmatter"}
```

**Restore:** `POST /api/note/{id}/restore/{timestamp}`

---

## Configuration

Denote Web uses a TOML configuration file for all settings. Create `denote-web.toml` in your home directory or specify with `-config`.

### API Keys (Optional)

Kagi key lookup order:

1. `KAGI_API_KEY` environment variable
2. `~/.authinfo` entry: `machine kagi.com login apikey password <key>`
3. `~/.config/shelley/secrets.env`: `KAGI_API_KEY=your-kagi-api-key`

OpenRouter key lookup:

```bash
# For voice transcription (OpenRouter)
OPENROUTER_API_KEY=sk-or-...
```

### Config File Format

```toml
# denote-web.toml
[server]
listen = ":8000"
notes_dir = "~/org/notes"

[publish]
publish_tag = "publish"    # Tag for public notes
prepublish_tag = "prepublish"  # Tag for draft notes

[[publish.sites]]
name = "example.com"
hosts = ["example.com", "www.example.com"]
dir = "~/published"
rsync_target = "user@server:/var/www"  # Optional
site_tag = ""  # Optional: additional required tag

# You can add multiple [[publish.sites]] sections
```

**Key Concepts:**
- **No default site**: You must define at least one `[[publish.sites]]` to enable publishing
- **site_tag**: When set, notes need BOTH the `publish_tag` AND this tag (e.g., `:publish:jitensha:`)
- **Multiple sites**: Add more `[[publish.sites]]` sections for different domains
- **No publish button**: If no sites are configured, the publish button is hidden

### CLI Flags Override

CLI flags override config file values:

| Flag | Description |
|------|-------------|
| `-config` | Path to config file |
| `-listen` | Address to listen on |
| `-notes` | Notes directory |
| `-publish-tag` | Publish tag override |
| `-prepublish-tag` | Prepublish tag override |

## Running the Server

### Systemd Service

```bash
sudo cp denote-web.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable denote-web
sudo systemctl start denote-web
```

---

## Maintenance Notes

### Debug Event Logging

The editor has a built-in debug logging system that sends events to `/tmp/events/` for troubleshooting.

**Enable in browser console:**
```javascript
window.DENOTE_DEBUG = true
```

**Disable:**
```javascript
window.DENOTE_DEBUG = false
```

**View logs:**
```bash
ls -la /tmp/events/
cat /tmp/events/*.json | jq .
```

**Clear logs:**
```bash
rm /tmp/events/*.json
```

Logged events include: `Enter-keydown`, `renderContent-start`, `pushUndo`, `performUndo-start`, `performUndo-render`, `performUndo-complete`, `performRedo-*`.

Each event includes: cursor position, editor line state, undo/redo stack lengths.

### Adding New Org Syntax

1. Add regex to `srv/org/parser.go`
2. Handle in `renderOrgToHTML()` or `formatInline()`
3. Add CSS in `srv/static/css/view.css`
4. If editable, update editor in `srv/static/js/edit.js`

### Adding New Endpoints

1. Add handler method to `Server` in `srv/server.go`
2. Register route in `Serve()` method
3. Add template in `srv/templates/` if needed
4. Add CSS/JS in `srv/static/css/` and `srv/static/js/`

### Testing

```bash
go test ./srv/...
```

---

## Static Site Publisher

### Overview

The `cmd/publish` tool exports selected notes as a static HTML site suitable for hosting on any static file server.

### Site Configuration

Sites are defined in `denote-web.toml` under the `[[publish.sites]]` section:

| Field | Description | Required |
|-------|-------------|----------|
| `name` | Site name (determines favicon/CSS) | Yes |
| `hosts` | List of hostnames that serve this site | Yes |
| `dir` | Output directory for generated files | Yes |
| `rsync_target` | Optional rsync destination for deploy | No |
| `site_tag` | Optional additional tag required | No |

### Site Tag Behavior

When `site_tag` is set:
- Notes need **both** `publish_tag` AND `site_tag` to be included
- Example: `site_tag = "jitensha"` means notes need `:publish:jitensha:` tags
- When empty, notes only need `publish_tag`

### Site Styling

| Site Name | Favicon | Theme |
|-----------|----------|-------|
| `poyo.co` | `favicon-poyo.svg` | Warm editorial theme shared by index, articles, and about page |
| `jitensha.coffee` | `favicon-jitensha.svg` | Off-white theme, whimsical |
| Other names | Falls back to `favicon-poyo.svg` | Default theme |

### CLI Override

You can also run publish directly with CLI flags (overrides config):

```bash
./publish-notes -notes ~/org/notes -out ./published -site poyo.co
./publish-notes -site-tag jitensha -site jitensha.coffee
```

### Shared Templates

The publisher uses the same `view.html` template as the main application, with conditionals based on a `Publish` flag:

| Element | Normal View | Published View |
|---------|-------------|----------------|
| Edit button | Visible | Hidden |
| Tags | Clickable links (filter) | Plain text spans |
| view.js | Included | Excluded |
| Backlink URLs | `/note/ID` | `/note/ID/` (trailing slash) |

Template files:
- `srv/templates/view.html` - Shared view template with conditionals
- `srv/templates/publish-base.html` - Minimal base for static output (no PWA/service worker)
- `srv/templates/about.html` - Static about page generated for poyo.co at `/about/`

### Tags

| Tag | Behavior |
|-----|----------|
| `publish` | Note is exported and listed in the index |
| `prepublish` | Note is exported but NOT listed in the index |

### RSS Feed

The publisher generates an RSS 2.0 feed (`feed.xml`) containing all published notes sorted by date (newest first).

Feed includes:
- Channel title, link, description
- Self-referencing Atom link (`rel="self"`)
- Items with title, link, GUID, pubDate, and description (first ~200 chars)

**Feed discovery:** The index includes `<link rel="alternate" type="application/rss+xml">` for browser/reader discovery.

### Link Filtering

- `[[denote:ID]]` links to published/prepublish notes become working links
- `[[denote:ID]]` links to unpublished notes become plain text
- Backlinks only show connections to other published/prepublish notes

### Usage

```bash
# Build the publisher
make publish

# Generate site with default settings
./publish-notes -out ./published

# Generate site with custom tags
./publish-notes -out ./published -publish-tag pub -prepublish-tag draft

# Generate for specific site styling
./publish-notes -out ./published -site poyo.co
./publish-notes -out ./published -site jitensha.coffee
```

### Output Structure

```
published/              # poyo.co output
├── index.html
├── favicon.svg
├── note/{identifier}/index.html
├── images/
└── static/css/
      └── site.css      # site-poyo.css (warm editorial theme)

jitensha-published/     # jitensha.coffee output
├── index.html
├── favicon.svg
├── note/{identifier}/index.html
├── images/
└── static/css/
      └── site.css      # site-jitensha.css (whimsical off-white)
```

### Site-Specific CSS

- `srv/static/css/site-poyo.css` - Warm editorial theme for poyo.co articles and about page, matching `index-poyo.css`
- `srv/static/css/site-jitensha.css` - Whimsical off-white theme for jitensha.coffee
- `srv/static/favicon-poyo.svg` - Poyo favicon
- `srv/static/favicon-jitensha.svg` - Jitensha favicon

### Serving

Both sites are served as systemd services on separate ports:

```bash
# Install and start poyo.co service
sudo cp srv/poyo-site.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now poyo-site

# Install and start jitensha.coffee service
sudo cp srv/jitensha-site.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now jitensha-site
```

Access:
- **poyo.co**: https://denote.exe.xyz:8767/
- **jitensha.coffee**: https://denote.exe.xyz:8768/

---

*Last updated: March 2026*
