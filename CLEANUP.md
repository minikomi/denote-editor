# Denote Web Cleanup Plan

## Completed ✓

### Phase 1: Remove Dead Code ✓
- [x] Deleted unused static files:
  - `srv/static/script.js`
  - `srv/static/zen.js`
  - `srv/static/zen-new.js`
  - `srv/static/zen-plain.js`
  - `srv/static/zen.css`
  - `srv/static/editor.js`
  - `srv/static/editor2.js`
  - `srv/static/editor.css`
  - `srv/static/editor2.css`
  - `srv/static/app.js`
- [x] Deleted unused template: `srv/templates/base.html`

### Phase 2: Extract Inline CSS ✓
- [x] `edit.html` - Extracted to `srv/static/css/edit.css` (771 lines)
- [x] `index.html` - Extracted to `srv/static/css/index.css` (557 lines)
- [x] `view.html` - Extracted to `srv/static/css/view.css` (527 lines)
- [x] `capture.html` - Extracted to `srv/static/css/capture.css` (88 lines)
- [x] `new.html` - Extracted to `srv/static/css/new.css` (210 lines)
- [x] `share.html` - Extracted to `srv/static/css/share.css` (166 lines)

### Phase 3: Extract Inline JavaScript ✓
- [x] `edit.html` - Extracted to `srv/static/js/edit.js` (2706 lines)
- [x] `index.html` - Extracted to `srv/static/js/index.js` (336 lines)
- [x] `view.html` - Extracted to `srv/static/js/view.js` (70 lines)
- [x] `capture.html` - Extracted to `srv/static/js/capture.js` (127 lines)
- [x] `new.html` - Extracted to `srv/static/js/new.js` (171 lines)
- [x] `share.html` - Extracted to `srv/static/js/share.js` (69 lines)

### File Organization ✓
- [x] Moved icons to `srv/static/icons/`
- [x] Created `srv/static/css/` for stylesheets
- [x] Created `srv/static/js/` for scripts

---

## Remaining Tasks (Optional)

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

## Current File Structure

```
srv/
├── static/
│   ├── css/
│   │   ├── capture.css     # 88 lines
│   │   ├── edit.css        # 771 lines
│   │   ├── index.css       # 557 lines
│   │   ├── new.css         # 210 lines
│   │   ├── share.css       # 166 lines
│   │   └── view.css        # 527 lines
│   ├── js/
│   │   ├── capture.js      # 127 lines
│   │   ├── edit.js         # 2706 lines
│   │   ├── index.js        # 336 lines
│   │   ├── new.js          # 171 lines
│   │   ├── share.js        # 69 lines
│   │   └── view.js         # 70 lines
│   ├── icons/
│   │   ├── icon-192.png
│   │   ├── icon-512.png
│   │   └── icon-maskable-512.png
│   ├── style.css           # Shared styles
│   ├── sw.js               # Service worker
│   └── manifest.json       # PWA manifest
├── templates/
│   ├── app.html            # 112 lines - Base template
│   ├── index.html          # 110 lines
│   ├── view.html           # 37 lines
│   ├── edit.html           # 141 lines
│   ├── new.html            # 36 lines
│   ├── capture.html        # 30 lines
│   ├── share.html          # 45 lines
│   ├── journal.html        # 98 lines (kept inline - small)
│   └── list.html           # 37 lines
├── org/
│   └── parser.go           # 822 lines
├── server.go               # 1167 lines
└── server_test.go          # 117 lines
```

---

## Results Summary

| File | Before | After | Reduction |
|------|--------|-------|-----------|
| edit.html | 3611 | 141 | 96% |
| index.html | 1005 | 110 | 89% |
| view.html | 636 | 37 | 94% |
| capture.html | 242 | 30 | 88% |
| new.html | 415 | 36 | 91% |
| share.html | 278 | 45 | 84% |
| Dead code removed | ~4500 lines | 0 | 100% |
| **Total reduction** | **~11,776 lines** | | |

Templates are now clean HTML with minimal inline content. CSS and JS are properly organized in separate files for easier maintenance and caching.
