# edit.js - Complete Feature Documentation

This document provides comprehensive documentation of the textarea+overlay editor in `edit.js` - the full-featured version with all editor capabilities.

---

## Part 1: Architecture Overview

### 1.1 Editor Structure

The editor consists of multiple layered components:

```
┌─────────────────────────────────────────────┐
│  .editor-area (relative container)          │
│  ┌───────────────────────────────────────┐  │
│  │  #editor-textarea                    │  │ ← Editable layer
│  └───────────────────────────────────────┘  │
│  ┌───────────────────────────────────────┐  │
│  │  #editor-overlay (position: absolute) │  │ ← Highlighted overlay
│  └───────────────────────────────────────┘  │
│  ┌───────────────────────────────────────┐  │
│  │  #gutter (fold toggles)               │  │
│  └───────────────────────────────────────┘  │
└─────────────────────────────────────────────┘
```

### 1.2 Line Structure

Each line in the overlay is a `<div class="line">` element with data attributes:

```html
<div class="line header h1" data-line-index="0" data-level="1">
    * My Heading
</div>
<div class="line" data-line-index="1">
    Regular paragraph text
</div>
```

---

## Part 2: Initialization

### 2.1 DENOTE_CONFIG

Server injects configuration:

```javascript
window.DENOTE_CONFIG = {
    noteId: '20240101T120000',
    initialContent: '# My Note\n\nContent here...',
    allTags: ['tag1', 'tag2', ...]
};
```

---

## Part 3: Undo/Redo System

### 3.1 Stack-Based Implementation

```javascript
const undoStack = [];
const redoStack = [];
const MAX_UNDO_HISTORY = 50;
let lastUndoSnapshot = null;
```

### 3.2 Debounced Saving

- **Debounced** (500ms): For natural typing pauses
- **Immediate**: For programmatic changes

```javascript
function saveUndoStateDebounced() {
    if (undoDebounceTimeout) clearTimeout(undoDebounceTimeout);
    undoDebounceTimeout = setTimeout(saveUndoState, 500);
}

function saveUndoStateImmediate() {
    if (undoDebounceTimeout) clearTimeout(undoDebounceTimeout);
    saveUndoState();
}
```

### 3.3 Deduplication

States only saved if content actually changed:

```javascript
if (lastUndoSnapshot && lastUndoSnapshot.value === currentState.value) {
    return; // No change, skip
}
```

---

## Part 4: Table Stub System

### 4.1 Why Stubs?

Long table lines wrap in textarea, causing height mismatch with overlay. Stubs solve this.

### 4.2 Stub Format

```
|!T0R0!|  (table 0, row 0)
|!T0R1!|  (table 0, row 1)
```

### 4.3 Conversion

```javascript
function contentToStubs(content) {
    // Replace real table lines with stubs
    // Store real data in tableStore Map
}

function stubsToContent(stubContent) {
    // Convert stubs back to real org content for saving
}
```

### 4.4 Stub Protection

The `beforeinput` handler prevents corruption:

- Backspace at start of line following stub → blocked
- Delete at end of line preceding stub → blocked
- Any deletion/typing within stub → blocked

---

## Part 5: Save System

### 5.1 Auto-Save

- Debounced 3-second delay after changes
- Status indicator: dirty → saving → saved

### 5.2 Beforeunload Warning

```javascript
window.addEventListener('beforeunload', (e) => {
    if (isDirty || hasPendingOperations()) {
        e.preventDefault();
    }
});
```

### 5.3 Back Button Handling

Wait for uploads/save before navigating away.

---

## Part 6: Toolbar Actions

### 6.1 Main Toolbar

| Button | Action |
|--------|--------|
| H | Toggle heading |
| • | Toggle list |
| ← | Dedent |
| → | Indent |
| ↩ | Undo |
| ↪ | Redo |
| 🔗 | Open link modal |
| 🖼 | Open image picker |
| ⋯ | More (overflow menu) |

### 6.2 Overflow Menu

| Button | Action |
|--------|--------|
| ☐ TODO | Cycle TODO state |
| ⊞ Table | Insert table |
| ▲ Move up | Move block up |
| ▼ Move down | Move block down |
| ⚙ Properties | Edit properties |
| 🕒 History | Version history |

---

## Part 7: Keyboard Shortcuts

### 7.1 Comma Shortcuts

| Shortcut | Action |
|----------|--------|
| `,h` | Insert header |
| `,l` | Insert list item |
| `,t` | Open table editor |
| `,d` | Open link modal |
| `,s` | Insert source block |

### 7.2 Tab/Dedent

- `Tab` → Indent line
- `Shift+Tab` → Dedent line

### 7.3 Smart Enter

- Continues lists with proper indentation
- Empty list item exits list mode
- In table: opens table editor

---

## Part 8: Header Folding

### 8.1 Fold State

Stored by header text content:

```javascript
let foldedHeaders = new Set(); // Track folded header texts
```

### 8.2 Cycle Fold

Three-state cycle: fold level 1 → level 2 → all open

```javascript
function cycleFold() {
    foldCycleState = (foldCycleState + 1) % (foldLevels.length + 1);
    // Update foldedHeaders based on current state
}
```

---

## Part 9: Block Movement

### 9.1 Headers

Move header + all content until next same-or-higher level:

```javascript
function getHeaderSubtree(lines, headerLineIndex) {
    const level = headerMatch[1].length;
    let end = headerLineIndex;
    for (let i = headerLineIndex + 1; i < lines.length; i++) {
        const nextMatch = lines[i].match(/^(\*+)\s/);
        if (nextMatch && nextMatch[1].length <= level) break;
        end = i;
    }
    return { start: headerLineIndex, end };
}
```

### 9.2 Lists

Move item + all deeper-indented children.

---

## Part 10: Link Modal

### 10.1 Two Tabs

- **Page**: Internal denote links (`denote:ID`)
- **URL**: External links

### 10.2 Link Detection

Detects if cursor is inside a `[[...]]` pattern for editing.

### 10.3 Page Search

- Search notes via API
- "Create new page" if no exact match
- Pressing Enter in search creates new page

---

## Part 11: Image Handling

### 11.1 Inserting Images

Opens file picker, supports multiple files.

### 11.2 Placeholder System

While uploading, shows placeholder:

```javascript
[[uploading:timestamp-filename.png]]
```

On success: `[[file:images/...]]`

On failure: `[[upload failed: filename]]`

### 11.3 Compression

Client-side resize to max 2000px, JPEG 85%:

```javascript
function compressImage(file, maxDimension = 2000, quality = 0.85) {
    // Canvas resize, strip EXIF
}
```

### 11.4 Retry Logic

2 retries, 30s timeout.

---

## Part 12: Voice Recorder

### 12.1 Recording Flow

1. Tap record → `navigator.mediaDevices.getUserMedia({ audio: true })`
2. Tap stop → MediaRecorder stops, chunks assembled
3. Playback for review
4. Optional transcription
5. Insert at cursor

### 12.2 Transcription

Checkbox to enable, sends to `/api/transcribe`.

### 12.3 File Size Warning

>25MB prompts confirmation (OpenRouter limit).

---

## Part 13: Tags Autocomplete

### 13.1 Dropdown

Shows suggestions matching typed prefix.

### 13.2 Keyboard Navigation

- ↑/↓ to navigate
- Enter to select
- Escape to close

### 13.3 Duplicate Prevention

Already-selected tags filtered from suggestions.

---

## Part 14: Properties Modal

### 14.1 Property Drawer Format

```org
* Heading
:PROPERTIES:
:CUSTOM_ID: my-id
:END:
```

### 14.2 Parsing

Finds nearest header, looks for `:PROPERTIES:` drawer after it.

### 14.3 Editing

Add/edit/delete key-value pairs.

---

## Part 15: Versions Modal

### 15.1 Loading Versions

API: `GET /api/note/{id}/versions`

### 15.2 Preview & Restore

Click version to preview content, "Restore" button to revert.

---

## Part 16: Date Modal

### 16.1 Date Display

Click date to open modal.

### 16.2 Date Format

Org-mode format: `<2024-01-15 Mon>`

---

## Part 17: DEADLINE/SCHEDULED

### 17.1 Long-Press Menu

Long-press (500ms) on TODO header shows menu:

- Set Deadline
- Set Scheduled
- Remove dates

### 17.2 Date Picker

Date input + optional time input.

### 17.3 Org Date Format

```javascript
function formatOrgDate(dateStr, timeStr, timeEndStr) {
    // Returns: "2024-01-15 Mon 14:30-15:00"
}
```

---

## Part 18: TODO Cycling

### 18.1 Heading States

```
* Heading → * TODO Heading → * DOING Heading → * DONE Heading → * Heading
```

### 18.2 List Item States

```
- item → - [ ] item → - [X] item → - item
```

### 18.3 Double-Tap

Mobile: double-tap header/list to cycle.

---

## Part 19: Mobile Interactions

### 19.1 Swipe Gestures

| Gesture | Action |
|---------|--------|
| Swipe right from left edge | Go back |
| Swipe left/right on header | Dedent/indent |

### 19.2 Long-Press

- TODO header → deadline menu
- Image → caption modal

### 19.3 Auto-Open Table Editor

On narrow screens, tapping table stub opens editor.

---

## Part 20: Table Operations

### 20.1 Table Editor Modal

Grid of inputs, keyboard navigation (Tab/Enter).

### 20.2 Operations

- Add/delete row/column
- Move row/column
- Realign columns

### 20.3 Navigation

- Tab → next cell (or new row at end)
- Enter → next row
- Ctrl+Arrow → cell navigation

---

## Part 21: Syntax Highlighting

### 21.1 Overlay Rendering

`renderHighlightedText()` builds HTML for each line.

### 21.2 Block Detection

`findBlockRegions()` identifies `# +BEGIN_...` / `# +END_...` blocks.

### 21.3 Table Detection

`findTableRegions()` identifies table rows, separators, headers.

### 21.4 Image Lines

`[[file:images/...]]` rendered with image preview.

---

## Part 22: Comma Shortcuts

Triggered by typing `,` followed by key:

```javascript
if (textarea.value[pos - 1] === ',' && ['h', 'l', 't', 'd', 's'].includes(e.key)) {
    handleCommaShortcut(e.key, pos);
}
```

---

## Part 23: Scroll Cursor to Center

After block moves or undo/redo:

```javascript
function scrollCursorToCenter() {
    const cursorY = lineNumber * lineHeight;
    const targetScroll = textareaTop + cursorY - (viewportHeight / 2);
    window.scrollTo({ top: Math.max(0, targetScroll) });
}
```

---

## Part 24: Virtual Keyboard Handling

### 24.1 Viewport Meta

```html
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
```

### 24.2 CSS Units

Uses `100dvh` (dynamic viewport height).

---

## Part 25: Smart Enter

### 25.1 List Continuation

When Enter pressed on list item:
- Continues with same indent and bullet
- Empty list item exits list

### 25.2 Checkbox Support

```javascript
const checkboxMatch = text.match(/^(\s*)([-+])\s+\[[ Xx]\]\s/);
```

---

## Part 26: Link Modal Delete

Delete button removes link but keeps description text.

---

## Part 27: Image Caption Modal

### 27.1 Trigger

Long-press on image line.

### 27.2 Caption Format

`#+CAPTION:` line before image.

---

## Part 28: Scroll Sync

### 28.1 Textarea → Overlay

```javascript
textarea.addEventListener('scroll', () => {
    overlay.scrollTop = textarea.scrollTop;
});
```

---

## Part 29: Focus Management

### 29.1 Mobile Focus Prevention

Toolbar buttons use `touchstart` with `preventDefault()` to avoid keyboard dismissal.

---

## Part 30: File Upload Progress

### 30.1 Multiple Uploads

Tracks all active uploads, shows combined progress:

```javascript
let activeUploads = 0;
let uploadProgressData = {}; // { id: { loaded, total } }
```

---

*Document Version: 1.2 - Complete editor feature documentation*
