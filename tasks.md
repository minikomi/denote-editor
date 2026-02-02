# Next Tasks: Swipe Gestures

## Swipe on Note List (Index Page)

### Goal
Add swipe gestures on note items in the list for quick actions.

### Swipe Right → Edit
- Swipe right on a note item to go directly to edit mode
- Show visual indicator (slide reveal or highlight)
- Threshold: 80px swipe distance

### Swipe Left → Quick Actions
- Swipe left to reveal action buttons:
  - Delete (with confirmation)
  - Quick tag toggle (e.g., toggle "refile" tag)
- Buttons slide in from the right
- Tap elsewhere to cancel

### Implementation Notes
- Add touch event handlers to `.note-item` elements
- Track `touchstart`, `touchmove`, `touchend`
- Use CSS `transform: translateX()` for smooth animation
- Prevent vertical scroll while swiping horizontally
- Consider haptic feedback on action trigger

### Files to Modify
- `srv/static/js/index.js` - Add swipe handlers
- `srv/static/css/index.css` - Swipe animations and action buttons
- `srv/templates/index.html` - Add action button markup if needed

---

## Swipe on Edit Page

### Current Swipe Gestures (Already Implemented)
- Swipe right from left edge (30px) → Go back to list
- Swipe left/right on headers → Indent/dedent

### New: Swipe on List Items
- Swipe left/right on list items (`- item`) to indent/dedent
- Same behavior as headers
- Threshold: 50px swipe distance

### New: Swipe Between Notes (Optional)
- Swipe left/right from edge to navigate to previous/next note
- Based on current sort order (modification time)
- Show peek preview of next note title

### Implementation Notes
- Extend existing swipe detection in `edit.js`
- Check for `.line` elements with list markers
- For note navigation, need to track current note's position in list

### Files to Modify
- `srv/static/js/edit.js` - Extend swipe handlers
- `srv/static/css/edit.css` - Transition animations
- `srv/server.go` - Add API for prev/next note IDs (if needed)

---

## Priority

1. **High**: Swipe right to edit on index (most useful)
2. **Medium**: Swipe on list items in editor (consistency with headers)
3. **Low**: Swipe left for quick actions on index (nice to have)
4. **Low**: Swipe between notes in editor (nice to have)

---

# Denote-Web Tasks

## Table Editing & Rendering Improvements

### Phase 1: Better Table Rendering (View Mode)
**Priority:** High | **Effort:** ~30 min | **Status:** DONE

Make tables look polished in view mode.

#### Tasks:
- [x] **Header row detection**
  - Detect first row as `<th>` when followed by separator line `|---+---|`
  - Update `renderOrgToHTML()` in `srv/org/parser.go`
  - Track `isFirstRow` and `sawSeparator` state
  
- [x] **Table CSS styling** in `srv/templates/view.html`
  - Add `.org-table` class to generated tables
  - Subtle borders (`border: 1px solid #e0dcd0`)
  - Header row: darker background (`#f0ede5`), bold text
  - Alternating row colors (zebra stripes via `tr:nth-child(even)`)
  - Proper cell padding (`8px 12px`)
  - Monospace font for alignment
  - Left-align text, right-align numbers (future: detect)
  
- [x] **Responsive tables**
  - Wrap table in `.org-table-wrapper` with `overflow-x: auto`
  - Ensure horizontal scroll on mobile

#### Files to modify:
- `srv/org/parser.go` - table parsing logic
- `srv/templates/view.html` - table CSS

---

### Phase 2A: Tab Navigation in Editor
**Priority:** Low | **Effort:** ~1 hour | **Status:** SKIPPED

Skipped - not useful on mobile. Visual table editor (2B) handles this better.

---

### Phase 2B: Visual Table Editor (Mobile-First)
**Priority:** High | **Effort:** ~3-4 hours | **Status:** DONE

Render tables as interactive HTML tables in the editor.

#### Tasks:
- [x] **Toolbar button** - Insert starter 2x2 table at cursor
- [x] **Table block detection**
  - In `renderContent()`, detect consecutive table rows
  - Group them into a table block
  
- [x] **Render as HTML table**
  - Create `<table class="org-table-edit">` with contenteditable cells
  - Each cell is a `<td contenteditable="true">`
  - Store original line indices as data attributes
  
- [x] **Sync edits back to text**
  - On cell blur/input, update the underlying text model
  - Maintain pipe alignment (calculate max width per column)
  
- [x] **Auto-align columns**
  - When cell content changes, recalculate column widths
  - Pad cells with spaces to align pipes
  
- [x] **Table editing CSS**
  - Match view mode styling
  - Highlight focused cell
  
- [x] **Add/Remove row/column buttons**
  - Touch-friendly buttons below table
  - + Row, + Col, - Row, - Col

#### Files modified:
- `srv/templates/edit.html` - editor JS and CSS

---

### Phase 3: Advanced Table Features (Future)
**Priority:** Low | **Effort:** ~4-6 hours | **Status:** BACKLOG

#### Tasks:
- [ ] **Table toolbar button**
  - Add table icon to toolbar
  - Click to insert new table template (2x2)
  
- [ ] **Row operations**
  - Add row above/below current row
  - Delete current row
  - Keyboard shortcuts (Ctrl+Shift+Up/Down)
  
- [ ] **Column operations**
  - Add column left/right
  - Delete current column
  - Keyboard shortcuts (Ctrl+Shift+Left/Right)
  
- [ ] **Context menu**
  - Right-click in table shows menu
  - Options: Insert row/column, Delete row/column, Toggle header
  
- [ ] **Column sorting**
  - Click header to sort ascending
  - Click again for descending
  - Visual indicator (▲/▼)
  
- [ ] **Column alignment markers**
  - Support org-mode `<l>`, `<r>`, `<c>` alignment
  - UI to toggle alignment per column

---

## Other Tasks

### Properties UI
- [x] Properties editor modal (gear icon in toolbar)
- [x] Properties display in view mode (collapsible badges)
- [x] Vertical layout for properties
- [x] Uppercase keys with badge styling

---

## Notes

### Org-mode Table Syntax Reference
```
| Header 1  | Header 2  |
|-----------+-----------|
| Cell 1    | Cell 2    |
| Cell 3    | Cell 4    |
```

- First row before `|---+---|` is header
- Separator line uses `-` and `+`
- Cells are separated by `|`
- Alignment: `<l>` left, `<r>` right, `<c>` center (in separator row)

### Test Files
- `/home/exedev/org/notes/20250705T122136--eeny-kanazawa__cafe_kamakura_place.org` - has Times table
