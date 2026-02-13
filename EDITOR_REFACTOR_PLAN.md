# Editor Refactor Plan: Textarea + Overlay Approach

## Current Problem

The editor uses `contenteditable` with multiple `<div>` elements (one per line). This creates constant conflicts with browser behavior:

1. **Chrome composition events** insert literal `\n` characters into text nodes during IME input
2. **Browser DOM mutations** create/merge divs unpredictably (e.g., on Enter, Backspace)
3. **Race conditions** between our keydown handlers and browser's queued input events
4. **Stale `data-line-index`** attributes after browser modifies DOM structure
5. **Every fix creates new edge cases** - we're fighting the browser, not working with it

This violates the original design decision AD-3 in ARCHITECTURE.md: "Inline Editor (No contenteditable)".

## Proposed Solution: Textarea + Overlay

Use a plain `<textarea>` for editing with a styled overlay for syntax highlighting.

```
┌─────────────────────────────────────┐
│  Styled Overlay (pointer-events:none)│  ← Shows syntax highlighting
│  ┌─────────────────────────────────┐│
│  │ * Header                        ││  ← Colored, styled
│  │ - List item                     ││
│  │ Plain text                      ││
│  └─────────────────────────────────┘│
├─────────────────────────────────────┤
│  Textarea (underneath, transparent) │  ← Actual editing happens here
│  ┌─────────────────────────────────┐│
│  │ * Header                        ││  ← Plain text, user types here
│  │ - List item                     ││
│  │ Plain text                      ││
│  └─────────────────────────────────┘│
└─────────────────────────────────────┘
```

### How It Works

1. **Textarea** is the actual editable element
   - User types directly in it
   - All browser text editing works naturally (Enter, Backspace, Undo, Redo, IME)
   - We just read `.value` to get content

2. **Overlay** is positioned exactly on top
   - Same font, size, padding, line-height as textarea
   - `pointer-events: none` so clicks pass through to textarea
   - Renders syntax-highlighted HTML from textarea content
   - Updated on every input event (debounced for performance)

3. **Synchronization**
   - Textarea has transparent text color (or very faint)
   - Overlay shows the colored/styled text
   - Scroll positions are synced
   - Cursor is visible in textarea (caret-color is set)

## Implementation Steps

### Phase 1: Basic Textarea Editor

1. **Modify `edit.html` template**
   - Replace the contenteditable `#editor` div with:
     ```html
     <div class="editor-container">
       <textarea id="editor-textarea"></textarea>
       <div id="editor-overlay"></div>
     </div>
     ```

2. **Add CSS for overlay positioning**
   ```css
   .editor-container {
     position: relative;
   }
   #editor-textarea {
     width: 100%;
     height: 100%;
     font-family: inherit;
     font-size: inherit;
     line-height: inherit;
     padding: inherit;
     color: transparent;
     caret-color: black;
     background: transparent;
     resize: none;
     border: none;
     outline: none;
   }
   #editor-overlay {
     position: absolute;
     top: 0;
     left: 0;
     right: 0;
     pointer-events: none;
     white-space: pre-wrap;
     word-wrap: break-word;
     /* Same font/padding as textarea */
   }
   ```

3. **Simplify `edit.js`**
   - Remove all contenteditable hacks:
     - No more `data-line-index` management
     - No more composition tracking
     - No more embedded newline fixes
     - No more custom Enter/Backspace handlers
   - Add simple input handler:
     ```javascript
     textarea.addEventListener('input', () => {
       updateOverlay();
       scheduleSave();
     });
     
     function updateOverlay() {
       const text = textarea.value;
       overlay.innerHTML = renderHighlightedText(text);
     }
     ```

4. **Implement `renderHighlightedText(text)`**
   - Split text by `\n`
   - For each line, apply syntax highlighting (headers, lists, etc.)
   - Return HTML string
   - Reuse existing `renderLineContent()` logic

### Phase 2: Feature Parity

5. **Smart Enter behavior** (optional enhancement)
   - Listen for Enter key
   - If on a list line, auto-insert `- ` prefix
   - If on empty list line, remove the prefix
   - This is simple string manipulation on `textarea.value`

6. **Keyboard shortcuts**
   - `,h` for header - insert `* ` at line start
   - `,l` for list - insert `- ` at line start
   - Tab/Shift+Tab for indent/dedent
   - All just string manipulation

7. **Undo/Redo**
   - Browser's native undo works in textarea!
   - Or use simple custom stack if needed

8. **Scroll sync**
   - Sync overlay scroll with textarea scroll
   ```javascript
   textarea.addEventListener('scroll', () => {
     overlay.scrollTop = textarea.scrollTop;
   });
   ```

9. **Line numbers / gutter**
   - Calculate line count from `textarea.value.split('\n').length`
   - Render gutter separately, sync with scroll

### Phase 3: Advanced Features

10. **Table editing**
    - Detect when cursor is in a table
    - Show table-specific toolbar
    - Table operations are string manipulation

11. **Image previews**
    - Detect `[[file:images/...]]` patterns
    - Show preview below the overlay (not inline)
    - Or show in a side panel

12. **Folding** (if needed)
    - Track folded sections by line number
    - Hide lines in overlay
    - Textarea still has full content (for saving)
    - Or: actually remove folded content from textarea, restore on unfold

## Files to Modify

1. `srv/templates/edit.html` - New HTML structure
2. `srv/static/css/edit.css` - Overlay positioning styles
3. `srv/static/js/edit.js` - Complete rewrite (will be much smaller)

## Migration Strategy

1. Create new `edit-v2.js` alongside existing `edit.js`
2. Test thoroughly
3. Once stable, replace `edit.js`
4. Update ARCHITECTURE.md to reflect the change

## Benefits

- **No more browser fights** - textarea just works
- **Native undo/redo** - browser handles it
- **IME/composition works** - no special handling needed
- **Simpler code** - maybe 50% less JavaScript
- **Predictable behavior** - text is just a string
- **Mobile keyboard works** - no focus/blur issues

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| Overlay sync issues | Careful CSS matching (font, padding, line-height) |
| Performance with large files | Debounce overlay updates, virtualize if needed |
| Cursor visibility | Use `caret-color`, ensure textarea is focused |
| Selection highlighting | Browser shows selection in textarea naturally |
| Copy/paste | Works naturally in textarea |

## Estimated Effort

- Phase 1 (basic): 2-3 hours
- Phase 2 (feature parity): 2-3 hours  
- Phase 3 (advanced): As needed

## References

- CodeMirror uses similar approach (but much more complex)
- Many "syntax highlighted textarea" libraries exist
- Original AD-3 decision in ARCHITECTURE.md supports this approach
