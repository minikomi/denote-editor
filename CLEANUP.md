# Denote Web Cleanup Plan

## Current State Analysis

### Templates (srv/templates/)
- `app.html` (112 lines) - Base template used by all pages
- `base.html` (29 lines) - **UNUSED** - Old base template, not referenced
- `index.html` (1005 lines) - Home page with inline CSS/JS
- `view.html` (636 lines) - Note preview with inline CSS/JS
- `edit.html` (3611 lines) - Editor with massive inline CSS/JS
- `new.html` (415 lines) - New note page
- `capture.html` (242 lines) - Quick capture
- `share.html` (278 lines) - Share functionality
- `journal.html` (98 lines) - Journal template
- `list.html` (37 lines) - List template

### Static Files (srv/static/)
**USED:**
- `app.js` (328 lines) - Used by base.html only (which is unused)
- `style.css` (758 lines) - Used by base.html and app.html
- `sw.js` (17 lines) - Service worker, registered in app.html
- `manifest.json` - PWA manifest
- `icon-*.png` - App icons

**UNUSED:**
- `script.js` (16 lines) - Not referenced anywhere
- `zen.js` (1179 lines) - Not referenced
- `zen-new.js` (577 lines) - Not referenced
- `zen-plain.js` (636 lines) - Not referenced
- `zen.css` (741 lines) - Not referenced
- `editor.js` (679 lines) - Not referenced
- `editor2.js` (1093 lines) - Not referenced
- `editor.css` (347 lines) - Not referenced
- `editor2.css` (257 lines) - Not referenced

### Go Files
- `cmd/srv/main.go` (30 lines) - Entry point
- `srv/server.go` (1167 lines) - Main server logic
- `srv/server_test.go` (117 lines) - Tests
- `srv/org/parser.go` (822 lines) - Org-mode parser

---

## Cleanup Tasks

### Phase 1: Remove Dead Code
- [ ] Delete unused static files:
  - `srv/static/script.js`
  - `srv/static/zen.js`
  - `srv/static/zen-new.js`
  - `srv/static/zen-plain.js`
  - `srv/static/zen.css`
  - `srv/static/editor.js`
  - `srv/static/editor2.js`
  - `srv/static/editor.css`
  - `srv/static/editor2.css`
- [ ] Delete unused template:
  - `srv/templates/base.html`
- [ ] Remove `srv/static/app.js` if only used by base.html

### Phase 2: Extract Inline Styles from Templates
The main templates have huge inline `<style>` blocks:

- [ ] `edit.html` - Extract ~600 lines of CSS to `edit.css`
- [ ] `index.html` - Extract ~300 lines of CSS to `index.css`
- [ ] `view.html` - Extract ~400 lines of CSS to `view.css`

### Phase 3: Extract Inline JavaScript from Templates
The main templates have massive inline `<script>` blocks:

- [ ] `edit.html` - Extract ~2800 lines of JS to `edit.js`
  - Table editing functions
  - Undo/redo
  - Toolbar handlers
  - Modal handlers
  - Folding logic
- [ ] `index.html` - Extract ~200 lines of JS to `index.js`
  - Filtering/search
  - Tag selection
  - Quick capture modal
- [ ] `view.html` - Extract ~50 lines of JS to `view.js`
  - Fold cycling
  - Maps embed loading

### Phase 4: Consolidate CSS
- [ ] Create shared CSS variables/base styles
- [ ] Consider merging common styles between pages
- [ ] Use `style.css` for shared styles, page-specific for unique

### Phase 5: Refactor server.go
- [ ] Consider splitting into multiple files:
  - `handlers.go` - HTTP handlers
  - `notes.go` - Note loading/saving
  - `api.go` - JSON API endpoints

---

## File Structure After Cleanup

```
srv/
├── static/
│   ├── css/
│   │   ├── common.css      # Shared styles
│   │   ├── index.css       # Index page styles
│   │   ├── view.css        # View page styles
│   │   └── edit.css        # Editor styles
│   ├── js/
│   │   ├── index.js        # Index page logic
│   │   ├── view.js         # View page logic
│   │   └── edit.js         # Editor logic
│   ├── sw.js
│   ├── manifest.json
│   └── icons/
│       └── *.png
├── templates/
│   ├── app.html            # Base template
│   ├── index.html          # Simplified, references CSS/JS
│   ├── view.html           # Simplified
│   ├── edit.html           # Simplified
│   ├── new.html
│   ├── capture.html
│   ├── share.html
│   ├── journal.html
│   └── list.html
├── org/
│   └── parser.go
├── server.go               # Or split into handlers.go, notes.go, api.go
└── server_test.go
```

---

## Priority Order

1. **Phase 1** - Quick win, removes ~4500 lines of dead code
2. **Phase 3** - Extract JS from edit.html (biggest impact, 2800+ lines)
3. **Phase 2** - Extract CSS (cleaner templates)
4. **Phase 4** - CSS consolidation (polish)
5. **Phase 5** - Server refactor (optional, lower priority)

---

## Notes

- All inline CSS uses `<style>` in `{{define "head"}}` blocks
- All inline JS uses `<script>` at end of `{{define "body"}}` blocks
- Templates use Go template syntax with `{{define}}` and `{{block}}`
- Editor JS is highly interconnected - extract carefully
- Consider keeping some critical CSS inline for faster first paint
