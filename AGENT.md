# Agent Instructions

This is a Go web application for viewing and editing Denote org-mode notes.

## Key Documentation

- **ARCHITECTURE.md** - Comprehensive documentation of all features, decisions, and implementation details
- **README.md** - Basic setup and running instructions
- **instructions.md** - Original feature specification and user guide
- **tasks.md** - Task tracking and implementation notes
- **CLEANUP.md** - Cleanup history and file organization

## Before Making Changes

1. **Read ARCHITECTURE.md** to understand existing design decisions and patterns
2. **Check tasks.md** for any related pending/completed work
3. **Follow existing patterns** in the codebase

## After Making Changes

1. **Update ARCHITECTURE.md** if you:
   - Add new features or endpoints
   - Change architectural decisions
   - Add new org-mode syntax support
   - Modify the editor or view mode behavior
   - Change file conventions or storage locations

2. **Update tasks.md** if the change relates to a tracked task

3. **Test the changes** by building and running:
   ```bash
   make build
   sudo systemctl restart denote-web
   ```

## Code Organization

```
srv/
├── server.go            # HTTP handlers and routing
├── org/parser.go        # Org-mode parser
├── templates/           # Go HTML templates
│   └── app.html         # Base layout template
└── static/
    ├── css/             # Page-specific CSS
    ├── js/              # Page-specific JS
    └── icons/           # PWA icons
```

## Key Design Principles

1. **No database** - Filesystem is the source of truth
2. **Mobile-first** - Touch-friendly, responsive design
3. **Vanilla JS** - No framework dependencies
4. **Denote-compatible** - Preserve Denote naming conventions and org-mode syntax

## Common Tasks

### Adding org-mode syntax support
1. Add regex to `srv/org/parser.go`
2. Handle in `renderOrgToHTML()` or `formatInline()`
3. Add CSS in `srv/static/css/view.css`
4. Update ARCHITECTURE.md "Supported Syntax" table

### Adding a new endpoint
1. Add handler to `srv/server.go`
2. Register in `Serve()` method
3. Add template if needed
4. Add CSS/JS in appropriate static files
5. Document in ARCHITECTURE.md "API Endpoints" section

### Adding editor features
1. Modify `srv/static/js/edit.js`
2. Add CSS in `srv/static/css/edit.css`
3. Document in ARCHITECTURE.md "Editor Features" section
