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
**Priority:** Medium | **Effort:** ~1 hour | **Status:** TODO

Allow Tab key to navigate between table cells while editing raw syntax.

#### Tasks:
- [ ] **Detect cursor in table row**
  - Check if current line matches `|...|` pattern
  
- [ ] **Tab key handler**
  - If in table: move cursor to next cell (after next `|`)
  - Shift+Tab: move to previous cell
  - If at last cell + Tab: create new row with same column count
  
- [ ] **Enter key in table**
  - Create new row with empty cells matching column count
  - Preserve column widths (pad with spaces)

#### Files to modify:
- `srv/templates/edit.html` - keydown handlers in editor JS

---

### Phase 2B: Visual Table Editor
**Priority:** Medium | **Effort:** ~3-4 hours | **Status:** TODO

Render tables as interactive HTML tables in the editor.

#### Tasks:
- [ ] **Table block detection**
  - In `renderContent()`, detect consecutive table rows
  - Group them into a table block
  
- [ ] **Render as HTML table**
  - Create `<table class="org-table-edit">` with contenteditable cells
  - Each cell is a `<td contenteditable="true">`
  - Store original line indices as data attributes
  
- [ ] **Sync edits back to text**
  - On cell blur/input, update the underlying text model
  - Maintain pipe alignment (calculate max width per column)
  
- [ ] **Auto-align columns**
  - When cell content changes, recalculate column widths
  - Pad cells with spaces to align pipes
  
- [ ] **Table editing CSS**
  - Match view mode styling
  - Highlight focused cell
  - Show resize handles (optional)

#### Files to modify:
- `srv/templates/edit.html` - editor JS and CSS
- Possibly extract to `srv/static/table-editor.js`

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
