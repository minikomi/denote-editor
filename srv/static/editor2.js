// Simple Org Editor - contenteditable with smart features
(function() {
    'use strict';

    // Elements
    const container = document.getElementById('editor-container');
    const titleInput = document.getElementById('note-title');
    const tagsInput = document.getElementById('tags-input');
    const tagsList = document.getElementById('tags-list');
    const saveBtn = document.getElementById('save-btn');
    const saveStatus = document.getElementById('save-status');

    // State
    let tags = INITIAL_TAGS || [];
    let isDirty = false;
    let lastHeaderLevel = 1;
    
    // History for undo/redo
    let history = [];
    let historyIndex = -1;
    const HISTORY_LIMIT = 50;

    // Editor element
    let editor = null;

    // Initialize
    function init() {
        createEditor();
        renderTags();
        bindEvents();
        saveHistory();
    }

    function createEditor() {
        container.innerHTML = '';
        
        // Create the main editor wrapper
        const wrapper = document.createElement('div');
        wrapper.className = 'org-editor-wrapper';
        
        // Create contenteditable
        editor = document.createElement('div');
        editor.className = 'org-editor';
        editor.contentEditable = true;
        editor.dataset.placeholder = 'Start writing...';
        
        // Set initial content with syntax highlighting
        setEditorContent(INITIAL_BODY || '');
        
        wrapper.appendChild(editor);
        container.appendChild(wrapper);
        
        // Bind editor events
        bindEditorEvents();
    }

    function setEditorContent(text) {
        editor.innerHTML = highlightSyntax(text);
        if (!text.trim()) {
            editor.classList.add('is-empty');
        }
    }

    function getEditorContent() {
        // Get plain text from editor, preserving line breaks
        return getPlainText(editor);
    }

    function getPlainText(el) {
        // For the editor, extract line by line from org-line divs
        if (el.classList && el.classList.contains('org-editor')) {
            const lines = el.querySelectorAll('.org-line');
            if (lines.length > 0) {
                return Array.from(lines).map(line => getLineText(line)).join('\n');
            }
            // Fallback: no highlighted structure yet, extract from raw DOM
            return extractRawText(el);
        }
        
        return extractRawText(el);
    }
    
    function extractRawText(el) {
        let text = '';
        for (const node of el.childNodes) {
            if (node.classList && node.classList.contains('org-handle')) {
                continue;
            }
            if (node.nodeType === Node.TEXT_NODE) {
                text += node.textContent;
            } else if (node.nodeName === 'BR') {
                text += '\n';
            } else if (node.nodeName === 'DIV' || node.nodeName === 'P') {
                if (text && !text.endsWith('\n')) text += '\n';
                text += extractRawText(node);
            } else {
                text += extractRawText(node);
            }
        }
        return text;
    }
    
    function getLineText(line) {
        // For empty lines, return empty string
        if (line.classList.contains('org-empty')) {
            return '';
        }
        
        // Build the line text from non-handle children
        let text = '';
        for (const node of line.childNodes) {
            if (node.classList && node.classList.contains('org-handle')) {
                continue;
            }
            if (node.nodeType === Node.TEXT_NODE) {
                text += node.textContent;
            } else if (node.classList && node.classList.contains('org-marker')) {
                text += node.textContent;
            } else if (node.classList && node.classList.contains('org-indent')) {
                text += node.textContent;
            } else if (node.nodeName === 'SPAN') {
                text += node.textContent;
            }
        }
        return text;
    }

    function highlightSyntax(text) {
        if (!text) return '';
        
        const lines = text.split('\n');
        return lines.map((line, i) => {
            const handle = `<span class="org-handle" data-line="${i}">⋮⋮</span>`;
            
            // Headers: * ** ***
            const headerMatch = line.match(/^(\*{1,3})\s+(.*)$/);
            if (headerMatch) {
                const level = headerMatch[1].length;
                return `<div class="org-line org-h${level}" data-line="${i}">${handle}<span class="org-marker">${headerMatch[1]}</span> ${escapeHtml(headerMatch[2])}</div>`;
            }
            
            // Checkbox: - [ ] or - [x]
            const checkboxMatch = line.match(/^(\s*)(-\s*\[)([ xX])(\]\s*)(.*)$/);
            if (checkboxMatch) {
                const indent = checkboxMatch[1];
                const checked = checkboxMatch[3].toLowerCase() === 'x';
                const content = checkboxMatch[5];
                return `<div class="org-line org-checkbox${checked ? ' checked' : ''}" data-indent="${indent.length}" data-line="${i}">${handle}<span class="org-indent">${indent}</span><span class="org-marker">- [${checkboxMatch[3]}]</span> ${escapeHtml(content)}</div>`;
            }
            
            // Bullet: - or +
            const bulletMatch = line.match(/^(\s*)([-+])\s+(.*)$/);
            if (bulletMatch) {
                const indent = bulletMatch[1];
                return `<div class="org-line org-bullet" data-indent="${indent.length}" data-line="${i}">${handle}<span class="org-indent">${indent}</span><span class="org-marker">${bulletMatch[2]}</span> ${escapeHtml(bulletMatch[3])}</div>`;
            }
            
            // Code block markers
            if (/^#\+begin_src/i.test(line.trim())) {
                return `<div class="org-line org-code-marker" data-line="${i}">${handle}<span class="org-marker">${escapeHtml(line)}</span></div>`;
            }
            if (/^#\+end_src/i.test(line.trim())) {
                return `<div class="org-line org-code-marker" data-line="${i}">${handle}<span class="org-marker">${escapeHtml(line)}</span></div>`;
            }
            
            // Quote block markers
            if (/^#\+begin_quote/i.test(line.trim())) {
                return `<div class="org-line org-quote-marker" data-line="${i}">${handle}<span class="org-marker">${escapeHtml(line)}</span></div>`;
            }
            if (/^#\+end_quote/i.test(line.trim())) {
                return `<div class="org-line org-quote-marker" data-line="${i}">${handle}<span class="org-marker">${escapeHtml(line)}</span></div>`;
            }
            
            // Regular paragraph
            if (line.trim()) {
                return `<div class="org-line org-paragraph" data-line="${i}">${handle}${escapeHtml(line)}</div>`;
            }
            
            // Empty line
            return `<div class="org-line org-empty" data-line="${i}">${handle}<br></div>`;
        }).join('');
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // Drag state
    let dragState = {
        active: false,
        lineEl: null,
        lineIndex: -1,
        startY: 0,
        placeholder: null
    };

    function bindEditorEvents() {
        editor.addEventListener('input', () => {
            isDirty = true;
            if (saveStatus) saveStatus.textContent = 'Unsaved';
            
            // Update empty state
            if (!editor.textContent.trim()) {
                editor.classList.add('is-empty');
            } else {
                editor.classList.remove('is-empty');
            }
            
            // Debounce syntax highlighting
            clearTimeout(editor.highlightTimeout);
            editor.highlightTimeout = setTimeout(() => {
                rehighlight();
            }, 500);
        });

        editor.addEventListener('keydown', handleKeyDown);
        
        // Touch events for swipe on content (not handles)
        let touchStartX = 0;
        let touchStartY = 0;
        let touchLine = null;
        let isDragging = false;
        
        editor.addEventListener('touchstart', e => {
            const handle = e.target.closest('.org-handle');
            if (handle) {
                // Start drag
                e.preventDefault();
                const line = handle.closest('.org-line');
                if (line) {
                    startDrag(line, e.touches[0].clientY);
                    isDragging = true;
                }
                return;
            }
            
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
            touchLine = getLineAtPoint(touchStartX, touchStartY);
        }, { passive: false });
        
        editor.addEventListener('touchmove', e => {
            if (dragState.active) {
                e.preventDefault();
                moveDrag(e.touches[0].clientY);
            }
        }, { passive: false });
        
        editor.addEventListener('touchend', e => {
            if (dragState.active) {
                endDrag();
                isDragging = false;
                return;
            }
            
            if (!touchLine || isDragging) return;
            
            const touchEndX = e.changedTouches[0].clientX;
            const touchEndY = e.changedTouches[0].clientY;
            const deltaX = touchEndX - touchStartX;
            const deltaY = touchEndY - touchStartY;
            
            // Only horizontal swipes
            if (Math.abs(deltaX) > 50 && Math.abs(deltaX) > Math.abs(deltaY) * 2) {
                handleSwipe(touchLine, deltaX > 0 ? 'right' : 'left');
            }
            
            touchLine = null;
        });
        
        // Mouse events for drag handles
        editor.addEventListener('mousedown', e => {
            const handle = e.target.closest('.org-handle');
            if (handle) {
                e.preventDefault();
                const line = handle.closest('.org-line');
                if (line) {
                    startDrag(line, e.clientY);
                }
            }
        });
        
        document.addEventListener('mousemove', e => {
            if (dragState.active) {
                moveDrag(e.clientY);
            }
        });
        
        document.addEventListener('mouseup', () => {
            if (dragState.active) {
                endDrag();
            }
        });
        
        editor.addEventListener('paste', e => {
            e.preventDefault();
            const text = e.clipboardData.getData('text/plain');
            document.execCommand('insertText', false, text);
        });
    }

    function startDrag(lineEl, clientY) {
        dragState.active = true;
        dragState.lineEl = lineEl;
        dragState.lineIndex = parseInt(lineEl.dataset.line);
        dragState.startY = clientY;
        
        // Create placeholder
        dragState.placeholder = document.createElement('div');
        dragState.placeholder.className = 'org-drag-placeholder';
        dragState.placeholder.style.height = lineEl.offsetHeight + 'px';
        
        // Style dragged element
        const rect = lineEl.getBoundingClientRect();
        lineEl.classList.add('dragging');
        lineEl.style.position = 'fixed';
        lineEl.style.top = rect.top + 'px';
        lineEl.style.left = rect.left + 'px';
        lineEl.style.width = rect.width + 'px';
        lineEl.style.zIndex = '1000';
        
        // Insert placeholder
        lineEl.parentNode.insertBefore(dragState.placeholder, lineEl);
        
        // Haptic feedback
        if (navigator.vibrate) navigator.vibrate(30);
    }

    function moveDrag(clientY) {
        if (!dragState.active || !dragState.lineEl) return;
        
        // Move dragged element
        const deltaY = clientY - dragState.startY;
        const origTop = parseFloat(dragState.lineEl.style.top) || 0;
        dragState.lineEl.style.top = (origTop + deltaY) + 'px';
        dragState.startY = clientY;
        
        // Find drop position
        const lines = Array.from(editor.querySelectorAll('.org-line:not(.dragging)'));
        const draggedRect = dragState.lineEl.getBoundingClientRect();
        const draggedMidY = draggedRect.top + draggedRect.height / 2;
        
        let insertBefore = null;
        for (const line of lines) {
            const rect = line.getBoundingClientRect();
            if (draggedMidY < rect.top + rect.height / 2) {
                insertBefore = line;
                break;
            }
        }
        
        // Move placeholder
        if (insertBefore) {
            editor.insertBefore(dragState.placeholder, insertBefore);
        } else {
            editor.appendChild(dragState.placeholder);
        }
    }

    function endDrag() {
        if (!dragState.active) return;
        
        const lineEl = dragState.lineEl;
        const placeholder = dragState.placeholder;
        
        // First, restore the dragged element to normal positioning
        lineEl.classList.remove('dragging');
        lineEl.style.position = '';
        lineEl.style.top = '';
        lineEl.style.left = '';
        lineEl.style.width = '';
        lineEl.style.zIndex = '';
        
        // Get all lines in their current visual order (excluding placeholder)
        const allElements = Array.from(editor.children);
        const placeholderIndex = allElements.indexOf(placeholder);
        const draggedIndex = allElements.indexOf(lineEl);
        
        // Remove placeholder from DOM
        if (placeholder && placeholder.parentNode) {
            placeholder.parentNode.removeChild(placeholder);
        }
        
        // If positions are different, we need to reorder
        if (placeholderIndex !== -1 && placeholderIndex !== draggedIndex) {
            // Get the text content of all lines in their original order
            const lines = [];
            editor.querySelectorAll('.org-line').forEach(line => {
                lines.push(getLineText(line));
            });
            
            // Calculate actual indices (accounting for placeholder)
            let fromIndex = dragState.lineIndex;
            let toIndex = placeholderIndex;
            if (draggedIndex < placeholderIndex) toIndex--;
            
            // Perform the move
            if (fromIndex !== toIndex && fromIndex >= 0 && fromIndex < lines.length && toIndex >= 0) {
                const [movedLine] = lines.splice(fromIndex, 1);
                if (toIndex > fromIndex) toIndex--;
                lines.splice(toIndex, 0, movedLine);
                
                // Update editor with new order
                setEditorContent(lines.join('\n'));
                saveHistory();
                markDirty();
            }
        }
        
        // Reset drag state
        dragState.active = false;
        dragState.lineEl = null;
        dragState.placeholder = null;
        dragState.lineIndex = -1;
    }

    function getLineAtPoint(x, y) {
        const lines = editor.querySelectorAll('.org-line');
        for (const line of lines) {
            const rect = line.getBoundingClientRect();
            if (y >= rect.top && y <= rect.bottom) {
                return line;
            }
        }
        return null;
    }

    function handleSwipe(line, direction) {
        const text = line.textContent;
        
        // Header swipe - change level
        if (line.classList.contains('org-h1') || 
            line.classList.contains('org-h2') || 
            line.classList.contains('org-h3')) {
            
            const match = text.match(/^(\*{1,3})\s+(.*)$/);
            if (match) {
                let level = match[1].length;
                if (direction === 'right' && level < 3) {
                    level++;
                } else if (direction === 'left' && level > 1) {
                    level--;
                } else {
                    return;
                }
                
                const newText = '*'.repeat(level) + ' ' + match[2];
                replaceLineContent(line, newText);
                lastHeaderLevel = level;
                saveHistory();
            }
            return;
        }
        
        // Bullet/checkbox swipe - indent/dedent
        if (line.classList.contains('org-bullet') || line.classList.contains('org-checkbox')) {
            const match = text.match(/^(\s*)([-+]\s*(?:\[[ xX]\]\s*)?)(.*)$/);
            if (match) {
                let indent = match[1];
                const marker = match[2];
                const content = match[3];
                
                if (direction === 'right') {
                    indent += '  ';
                } else if (direction === 'left' && indent.length >= 2) {
                    indent = indent.slice(2);
                } else {
                    return;
                }
                
                const newText = indent + marker + content;
                replaceLineContent(line, newText);
                saveHistory();
            }
        }
    }

    function replaceLineContent(line, newText) {
        // Save cursor position
        const selection = window.getSelection();
        const wasInLine = selection.rangeCount > 0 && line.contains(selection.anchorNode);
        
        // Replace with rehighlight
        const newHtml = highlightSyntax(newText);
        const temp = document.createElement('div');
        temp.innerHTML = newHtml;
        const newLine = temp.firstChild;
        
        line.parentNode.replaceChild(newLine, line);
        
        // Restore cursor if needed
        if (wasInLine) {
            const range = document.createRange();
            const textNode = getFirstTextNode(newLine);
            if (textNode) {
                range.setStart(textNode, textNode.length);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
            }
        }
        
        markDirty();
    }

    function getFirstTextNode(el) {
        for (const node of el.childNodes) {
            if (node.nodeType === Node.TEXT_NODE && node.textContent.trim()) {
                return node;
            }
            const found = getFirstTextNode(node);
            if (found) return found;
        }
        return null;
    }

    function handleKeyDown(e) {
        if (e.key === 'Enter') {
            handleEnter(e);
        } else if (e.key === 'Tab') {
            handleTab(e);
        } else if (e.key === 'Backspace') {
            // Let it happen naturally, rehighlight will fix it
        }
    }

    function handleEnter(e) {
        const selection = window.getSelection();
        if (!selection.rangeCount) return;
        
        const range = selection.getRangeAt(0);
        
        // Find which org-line the cursor is in
        let cursorLineEl = null;
        let node = range.startContainer;
        while (node && node !== editor) {
            if (node.classList && node.classList.contains('org-line')) {
                cursorLineEl = node;
                break;
            }
            node = node.parentNode;
        }
        
        // If not in a highlighted structure, let browser handle it naturally
        // The rehighlight will fix things up afterwards
        if (!cursorLineEl) {
            return; // Don't prevent default
        }
        
        // Get the text of the current line (excluding handles)
        const currentLine = getLineText(cursorLineEl);
        
        // Check if cursor is at end of line
        let textAfterCursor = '';
        if (range.collapsed) {
            try {
                const afterRange = document.createRange();
                afterRange.setStart(range.endContainer, range.endOffset);
                afterRange.setEndAfter(cursorLineEl);
                textAfterCursor = afterRange.toString().replace(/^⋮⋮/, '').trim();
            } catch (err) {
                textAfterCursor = '';
            }
        }
        
        // Check if line is header
        const headerMatch = currentLine.match(/^(\*{1,3})\s+(.*)$/);
        if (headerMatch) {
            const level = headerMatch[1].length;
            const content = headerMatch[2];
            
            if (!content.trim()) {
                // Empty header - convert to paragraph
                e.preventDefault();
                replaceLineElement(cursorLineEl, '');
                return;
            }
            
            // At end of line - continue with same level header
            if (!textAfterCursor) {
                e.preventDefault();
                insertTextAtCursor('\n' + '*'.repeat(level) + ' ');
                lastHeaderLevel = level;
                return;
            }
        }
        
        // Check if line is checkbox
        const checkboxMatch = currentLine.match(/^(\s*)-\s*\[[ xX]\]\s*(.*)$/);
        if (checkboxMatch) {
            const indent = checkboxMatch[1];
            const content = checkboxMatch[2];
            
            if (!content.trim()) {
                e.preventDefault();
                replaceLineElement(cursorLineEl, '');
                return;
            }
            
            if (!textAfterCursor) {
                e.preventDefault();
                insertTextAtCursor('\n' + indent + '- [ ] ');
                return;
            }
        }
        
        // Check if line is bullet
        const bulletMatch = currentLine.match(/^(\s*)[-+]\s+(.*)$/);
        if (bulletMatch) {
            const indent = bulletMatch[1];
            const content = bulletMatch[2];
            
            if (!content.trim()) {
                e.preventDefault();
                replaceLineElement(cursorLineEl, '');
                return;
            }
            
            if (!textAfterCursor) {
                e.preventDefault();
                insertTextAtCursor('\n' + indent + '- ');
                return;
            }
        }
        
        // For plain paragraphs, let browser handle Enter but rehighlight quickly after
        // This preserves natural editing feel while maintaining our structure
        setTimeout(() => {
            clearTimeout(editor.highlightTimeout);
            editor.highlightTimeout = setTimeout(() => rehighlight(), 10);
        }, 0);
    }
    
    function insertTextAtCursor(text) {
        document.execCommand('insertText', false, text);
        // Trigger rehighlight soon to fix up the structure
        clearTimeout(editor.highlightTimeout);
        editor.highlightTimeout = setTimeout(() => {
            rehighlight();
        }, 50);
    }
    
    function replaceLineElement(lineEl, newText) {
        if (!lineEl) return;
        
        if (newText === '') {
            // Remove the line
            const nextEl = lineEl.nextElementSibling || lineEl.previousElementSibling;
            lineEl.remove();
            if (nextEl) {
                // Focus on adjacent line
                const editable = nextEl.querySelector('[contenteditable]') || nextEl;
                editable.focus();
            }
        } else {
            // Replace with new content
            const newHtml = highlightSyntax(newText);
            const temp = document.createElement('div');
            temp.innerHTML = newHtml;
            const newLine = temp.firstChild;
            lineEl.replaceWith(newLine);
            // Focus on new line
            const range = document.createRange();
            range.selectNodeContents(newLine);
            range.collapse(false);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        }
        markDirty();
    }

    function insertLineAfter(line, newText) {
        const newHtml = highlightSyntax(newText);
        const temp = document.createElement('div');
        temp.innerHTML = newHtml;
        const newLine = temp.firstChild;
        
        line.parentNode.insertBefore(newLine, line.nextSibling);
        
        // Move cursor to new line
        const range = document.createRange();
        const textNode = getLastTextNode(newLine) || newLine;
        if (textNode.nodeType === Node.TEXT_NODE) {
            range.setStart(textNode, textNode.length);
        } else {
            range.selectNodeContents(newLine);
            range.collapse(false);
        }
        
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        
        markDirty();
        saveHistory();
    }

    function getLastTextNode(el) {
        const nodes = el.childNodes;
        for (let i = nodes.length - 1; i >= 0; i--) {
            const node = nodes[i];
            if (node.nodeType === Node.TEXT_NODE) {
                return node;
            }
            const found = getLastTextNode(node);
            if (found) return found;
        }
        return null;
    }

    function handleTab(e) {
        e.preventDefault();
        
        const selection = window.getSelection();
        if (!selection.rangeCount) return;
        
        const range = selection.getRangeAt(0);
        const line = range.startContainer.closest ? 
            range.startContainer.closest('.org-line') :
            range.startContainer.parentElement?.closest('.org-line');
        
        if (!line) return;
        
        // Only indent/dedent lists
        if (line.classList.contains('org-bullet') || line.classList.contains('org-checkbox')) {
            const direction = e.shiftKey ? 'left' : 'right';
            handleSwipe(line, direction);
        }
    }

    function rehighlight() {
        const text = getEditorContent();
        const selection = window.getSelection();
        
        // Save cursor position as text offset
        let cursorOffset = 0;
        if (selection.rangeCount > 0) {
            const range = selection.getRangeAt(0);
            const preRange = document.createRange();
            preRange.selectNodeContents(editor);
            preRange.setEnd(range.startContainer, range.startOffset);
            cursorOffset = preRange.toString().length;
        }
        
        // Rehighlight
        editor.innerHTML = highlightSyntax(text);
        
        // Restore cursor
        restoreCursor(cursorOffset);
    }

    function restoreCursor(offset) {
        let current = 0;
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
        let node;
        
        while (node = walker.nextNode()) {
            const len = node.length;
            if (current + len >= offset) {
                const range = document.createRange();
                range.setStart(node, offset - current);
                range.collapse(true);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
                return;
            }
            current += len;
        }
    }

    // Toolbar actions
    function insertHeader() {
        const selection = window.getSelection();
        if (!selection.rangeCount) {
            // No selection, append at end
            const text = getEditorContent();
            const newText = text + (text.endsWith('\n') ? '' : '\n') + '*'.repeat(lastHeaderLevel) + ' ';
            setEditorContent(newText);
            focusEnd();
            return;
        }
        
        const range = selection.getRangeAt(0);
        const line = range.startContainer.closest ? 
            range.startContainer.closest('.org-line') :
            range.startContainer.parentElement?.closest('.org-line');
        
        if (line) {
            const text = line.textContent;
            // If already a header, change level
            const headerMatch = text.match(/^(\*{1,3})\s+(.*)$/);
            if (headerMatch) {
                let level = headerMatch[1].length;
                level = level >= 3 ? 1 : level + 1;
                replaceLineContent(line, '*'.repeat(level) + ' ' + headerMatch[2]);
                lastHeaderLevel = level;
            } else {
                // Convert to header
                replaceLineContent(line, '*'.repeat(lastHeaderLevel) + ' ' + text);
            }
        }
        
        saveHistory();
    }

    function insertBullet() {
        const selection = window.getSelection();
        if (!selection.rangeCount) return;
        
        const range = selection.getRangeAt(0);
        const line = range.startContainer.closest ? 
            range.startContainer.closest('.org-line') :
            range.startContainer.parentElement?.closest('.org-line');
        
        if (line) {
            const text = line.textContent;
            // If already a bullet, convert to checkbox
            if (line.classList.contains('org-bullet')) {
                const match = text.match(/^(\s*)[-+]\s+(.*)$/);
                if (match) {
                    replaceLineContent(line, match[1] + '- [ ] ' + match[2]);
                }
            } else if (line.classList.contains('org-checkbox')) {
                // Convert back to paragraph
                const match = text.match(/^(\s*)-\s*\[[ xX]\]\s*(.*)$/);
                if (match) {
                    replaceLineContent(line, match[2]);
                }
            } else {
                // Convert to bullet
                replaceLineContent(line, '- ' + text);
            }
        }
        
        saveHistory();
    }

    function insertCheckbox() {
        const selection = window.getSelection();
        if (!selection.rangeCount) return;
        
        const range = selection.getRangeAt(0);
        const line = range.startContainer.closest ? 
            range.startContainer.closest('.org-line') :
            range.startContainer.parentElement?.closest('.org-line');
        
        if (line) {
            const text = line.textContent;
            // Toggle checkbox state or convert to checkbox
            if (line.classList.contains('org-checkbox')) {
                const match = text.match(/^(\s*)-\s*\[([ xX])\]\s*(.*)$/);
                if (match) {
                    const checked = match[2].toLowerCase() === 'x';
                    replaceLineContent(line, match[1] + '- [' + (checked ? ' ' : 'x') + '] ' + match[3]);
                }
            } else {
                // Convert to checkbox
                const bulletMatch = text.match(/^(\s*)[-+]\s+(.*)$/);
                if (bulletMatch) {
                    replaceLineContent(line, bulletMatch[1] + '- [ ] ' + bulletMatch[2]);
                } else {
                    replaceLineContent(line, '- [ ] ' + text);
                }
            }
        }
        
        saveHistory();
    }

    function focusEnd() {
        editor.focus();
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    }

    // History management
    function saveHistory() {
        const content = getEditorContent();
        
        // Don't save if same as current
        if (history[historyIndex] === content) return;
        
        // Remove future history
        history = history.slice(0, historyIndex + 1);
        history.push(content);
        
        if (history.length > HISTORY_LIMIT) {
            history.shift();
        }
        
        historyIndex = history.length - 1;
        updateUndoRedoState();
    }

    function undo() {
        if (historyIndex > 0) {
            historyIndex--;
            setEditorContent(history[historyIndex]);
            markDirty();
            updateUndoRedoState();
        }
    }

    function redo() {
        if (historyIndex < history.length - 1) {
            historyIndex++;
            setEditorContent(history[historyIndex]);
            markDirty();
            updateUndoRedoState();
        }
    }

    function updateUndoRedoState() {
        const undoBtn = document.querySelector('[data-action="undo"]');
        const redoBtn = document.querySelector('[data-action="redo"]');
        if (undoBtn) undoBtn.classList.toggle('disabled', historyIndex <= 0);
        if (redoBtn) redoBtn.classList.toggle('disabled', historyIndex >= history.length - 1);
    }

    function markDirty() {
        isDirty = true;
        saveStatus.textContent = 'Unsaved';
    }

    // Tags
    function renderTags() {
        tagsList.innerHTML = '';
        tags.forEach((tag, i) => {
            const el = document.createElement('span');
            el.className = 'zen-tag';
            el.innerHTML = `${tag}<span class="zen-tag-remove" data-index="${i}">×</span>`;
            tagsList.appendChild(el);
        });
    }

    function addTag(tag) {
        tag = tag.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (tag && !tags.includes(tag)) {
            tags.push(tag);
            renderTags();
            markDirty();
        }
    }

    function removeTag(index) {
        tags.splice(index, 1);
        renderTags();
        markDirty();
    }

    // Save
    async function save() {
        // For new notes, we use form submission
        if (typeof IS_NEW_NOTE !== 'undefined' && IS_NEW_NOTE) {
            // Update hidden fields and submit form
            const bodyInput = document.getElementById('body-input');
            const tagsHidden = document.getElementById('tags-hidden');
            if (bodyInput) bodyInput.value = getEditorContent();
            if (tagsHidden) tagsHidden.value = tags.join(', ');
            document.getElementById('new-note-form').submit();
            return;
        }
        
        saveStatus.textContent = 'Saving...';

        const formData = new FormData();
        formData.append('title', titleInput.value);
        formData.append('tags', tags.join(', '));
        formData.append('body', getEditorContent());

        try {
            const res = await fetch(`/note/${NOTE_ID}/save`, {
                method: 'POST',
                body: formData
            });

            if (res.ok) {
                isDirty = false;
                saveStatus.textContent = 'Saved';
                setTimeout(() => {
                    if (!isDirty) saveStatus.textContent = 'Draft';
                }, 2000);
            } else {
                saveStatus.textContent = 'Error';
            }
        } catch (err) {
            saveStatus.textContent = 'Error';
        }
    }

    // Event bindings
    function bindEvents() {
        saveBtn.addEventListener('click', save);
        
        document.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                save();
            }
            if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
                if (e.shiftKey) {
                    e.preventDefault();
                    redo();
                } else {
                    e.preventDefault();
                    undo();
                }
            }
        });

        titleInput.addEventListener('input', markDirty);

        tagsInput.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addTag(tagsInput.value);
                tagsInput.value = '';
            }
            if (e.key === 'Backspace' && tagsInput.value === '' && tags.length > 0) {
                removeTag(tags.length - 1);
            }
        });

        tagsList.addEventListener('click', e => {
            if (e.target.classList.contains('zen-tag-remove')) {
                removeTag(parseInt(e.target.dataset.index));
            }
        });

        // Toolbar buttons
        document.querySelectorAll('.zen-toolbar-btn[data-action]').forEach(btn => {
            btn.addEventListener('click', () => {
                const action = btn.dataset.action;
                if (action === 'undo') undo();
                else if (action === 'redo') redo();
                else if (action === 'indent') {
                    const sel = window.getSelection();
                    if (sel.rangeCount) {
                        const line = sel.getRangeAt(0).startContainer.closest?.('.org-line') ||
                            sel.getRangeAt(0).startContainer.parentElement?.closest('.org-line');
                        if (line) handleSwipe(line, 'right');
                    }
                }
                else if (action === 'outdent') {
                    const sel = window.getSelection();
                    if (sel.rangeCount) {
                        const line = sel.getRangeAt(0).startContainer.closest?.('.org-line') ||
                            sel.getRangeAt(0).startContainer.parentElement?.closest('.org-line');
                        if (line) handleSwipe(line, 'left');
                    }
                }
            });
        });

        document.querySelectorAll('.zen-toolbar-btn[data-type]').forEach(btn => {
            btn.addEventListener('click', () => {
                const type = btn.dataset.type;
                if (type === 'h1') insertHeader();
                else if (type === 'bullet') insertBullet();
                else if (type === 'checkbox') insertCheckbox();
            });
        });

        window.addEventListener('beforeunload', e => {
            if (isDirty) {
                e.preventDefault();
                e.returnValue = '';
            }
        });
        
        // For new note form submission
        const form = document.getElementById('new-note-form');
        if (form) {
            form.addEventListener('submit', e => {
                const bodyInput = document.getElementById('body-input');
                const tagsHidden = document.getElementById('tags-hidden');
                if (bodyInput) bodyInput.value = getEditorContent();
                if (tagsHidden) tagsHidden.value = tags.join(', ');
            });
        }
    }

    // Start
    init();
})();
