# CodeMirror 6 Org-Mode Implementation

## Summary

This document describes the CodeMirror 6 org-mode implementation for Denote.

## Files Modified/Created

1. **`srv/static/js/cm6-editor.js`** (667 lines)
   - Complete CodeMirror 6 org-mode editor implementation
   - Syntax highlighting for org-mode syntax
   - Folding for headers, code blocks, and property drawers
   - Table editing with keyboard shortcuts

2. **`srv/static/js/edit.js`** (4128 lines)
   - Added CM6-aware table toolbar handlers
   - Falls back to old behavior when CM6 is not used

## Features Implemented

### 1. Org-Mode Syntax Highlighting

The `orgMode` StreamLanguage extension supports:
- Headers (asterisks at line start)
- TODO keywords (TODO, NEXT, DONE, WAITING, etc.)
- Tags (:tag:)
- Links ([[link]] or [[link][description]])
- Timestamps (<2024-01-01 Sun> and [2024-01-01])
- Planning keywords (DEADLINE:, SCHEDULED:, CLOSED:)
- Code blocks (#+BEGIN_SRC, #+END_SRC)
- Property drawers (#+PROPERTIES:, #+END_PROPERTIES)
- Emphasis (*bold*, ~monospace~, =quote=, _italic_)
- Comments (# ...)
- List items (-, +, *)
- Checkboxes ([ ], [x], [X])

### 2. Folding

Custom fold function `orgFold` that folds:
- Header sections (based on headline level)
- Code blocks (BEGIN...END regions)
- Property drawers

Folding is integrated with CodeMirror's built-in fold gutter.

### 3. Table Editing

The `orgTable` utility object provides:
- `isInTable(view)` - Check if cursor is inside a table
- `getBounds(view)` - Get table start/end line numbers
- `getCol(view)` - Get current column number
- `insertCol(view, after)` - Insert column
- `deleteCol(view)` - Delete current column
- `insertRow(view, after)` - Insert row
- `deleteRow(view)` - Delete current row
- `realign(view)` - Align table columns

### 4. Keyboard Shortcuts

Table navigation:
- `Tab` - Move to next cell
- `Shift+Tab` - Move to previous cell

Table manipulation (M- prefix = Alt on most systems):
- `M-Right` - Insert column
- `M-Left` - Delete column
- `M-Down` - Insert row
- `M-Up` - Delete row
- `C-c C-r` - Realign table

### 5. Window Exports

The module exports these for integration:

```javascript
window.initCodeMirror6(textareaId, initialContent, options)
// Initialize the editor manually

window.cmEditorView
// Reference to the CodeMirror view instance

window.cm6TableOps
// Table operation helpers for toolbar integration

window.cm6Utils
// Debug utilities
```

## Usage

The editor auto-initializes when the DOM is ready. To manually initialize:

```javascript
const view = initCodeMirror6('textarea-id', 'initial content', {
    search: false  // Disable search panel
});
```

## Bundle Size

Estimated gzipped size: ~100-150 kB

Includes:
- @codemirror/view (~480 kB unpacked)
- @codemirror/state (~433 kB unpacked)
- @codemirror/language (~309 kB unpacked)
- @codemirror/lang-markdown (~72 kB unpacked)
- @lezer/markdown (~452 kB unpacked)

## Future Enhancements

1. **Better table navigation** - Row-based navigation (up/down)
2. **Table cell selection** - Visual cell selection
3. **Table formulas** - Basic org-mode table formulas
4. **Lezer parser** - Full org-mode grammar for better parsing
5. **Org babel** - Source block syntax and execution
6. **Agenda support** - TODO items and scheduling

## Notes

- Uses ESM imports from esm.sh CDN
- No build step required
- Falls back to old editor behavior when `DENOTE_CONFIG.useCodeMirror` is not set
- Table stubs (|...) are handled specially for compatibility
