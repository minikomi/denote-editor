# Agent Instructions

Go web application for viewing and editing Denote org-mode notes.

## Key Files

- **ARCHITECTURE.md** - Features, endpoints, design decisions
- **srv/server.go** - HTTP handlers and routing
- **srv/org/parser.go** - Org-mode parser
- **srv/templates/** - Go HTML templates (app.html is base layout)
- **srv/static/css/** - Page-specific CSS
- **srv/static/js/** - Page-specific JS

## Design Principles

1. **No database** - Filesystem is source of truth
2. **Mobile-first** - Touch-friendly, responsive
3. **Vanilla JS** - No framework dependencies
4. **Denote-compatible** - Preserve naming conventions and org-mode syntax

## Before Changes

Read ARCHITECTURE.md to understand existing patterns.

## After Changes

1. Update ARCHITECTURE.md if adding features/endpoints/syntax
2. Test: `make build && sudo systemctl restart denote-web`

## Testing

Test note for browser testing: `testnotes/20240101T120000--test-note__test.org`

```bash
# Copy test note to notes directory
cp testnotes/20240101T120000--test-note__test.org ~/org/notes/
sudo systemctl restart denote-web

# Edit test note at:
# http://localhost:8000/note/20240101T120000/edit
```

Test note contains headers, plain text lines, and list items for testing toolbar buttons.

## Common Tasks

### Adding org-mode syntax
1. Add regex to `srv/org/parser.go`
2. Handle in `renderOrgToHTML()` or `formatInline()`
3. Add CSS in `srv/static/css/view.css`
4. Update ARCHITECTURE.md

### Adding endpoint
1. Add handler to `srv/server.go`
2. Register in `Serve()` method
3. Add template/CSS/JS as needed
4. Update ARCHITECTURE.md

### Adding editor features
1. Modify `srv/static/js/edit.js`
2. Add CSS in `srv/static/css/edit.css`
3. Update ARCHITECTURE.md
