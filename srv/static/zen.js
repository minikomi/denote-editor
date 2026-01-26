// Zen Editor - Minimal block-based org editor with gesture support
(function() {
    // console.log('Zen editor script loaded');
    // console.log('Zen editor initialized');
    'use strict';

    // Elements
    const container = document.getElementById('editor-container');
    const titleInput = document.getElementById('note-title');
    const tagsInput = document.getElementById('tags-input');
    const tagsList = document.getElementById('tags-list');
    const saveBtn = document.getElementById('save-btn');
    const saveStatus = document.getElementById('save-status');
    const addBlockBtn = document.getElementById('add-block-btn');
    const blockMenu = document.getElementById('block-menu');

    // State
    // console.log('INITIAL_BODY:', INITIAL_BODY);
    // console.log('INITIAL_TAGS:', INITIAL_TAGS);
    let blocks = [];
    let tags = INITIAL_TAGS || [];
    let activeBlockIndex = 0;
    let isDirty = false;
    let slashMenu = null;
    
    // Undo/Redo history
    let history = [];
    let historyIndex = -1;
    const HISTORY_LIMIT = 50;

    // Drag state
    let dragState = {
        active: false,
        longPressTimer: null,
        startY: 0,
        currentY: 0,
        draggedIndex: -1,
        draggedEl: null,
        placeholder: null,
        blockPositions: []
    };

    // Initialize
    function init() {
        // console.log('Initializing zen editor');
        try {
            blocks = parseOrgContent(INITIAL_BODY || '');
            // console.log('Parsed content, blocks length:', blocks.length);
            if (blocks.length === 0) {
                blocks.push({ type: 'paragraph', content: '' });
            }
            renderTags();
            renderBlocks();
            // console.log('Calling bindEvents');
            bindEvents();
            focusBlock(0);
            // Initialize history
            saveHistory();
            // console.log('Zen editor initialized');
        } catch (e) {
            console.error('Error initializing zen editor:', e);
        }
    }

    // Parse org-mode content into blocks
    function parseOrgContent(content) {
        if (!content || !content.trim()) return [];

        const lines = content.split('\n');
        const result = [];
        let i = 0;

        while (i < lines.length) {
            const line = lines[i];

            // Code block
            if (/^#\+begin_src/i.test(line.trim())) {
                let code = [];
                i++;
                while (i < lines.length && !/^#\+end_src/i.test(lines[i].trim())) {
                    code.push(lines[i]);
                    i++;
                }
                result.push({ type: 'code', content: code.join('\n') });
                i++;
                continue;
            }

            // Quote block
            if (/^#\+begin_quote/i.test(line.trim())) {
                let quote = [];
                i++;
                while (i < lines.length && !/^#\+end_quote/i.test(lines[i].trim())) {
                    quote.push(lines[i]);
                    i++;
                }
                result.push({ type: 'quote', content: quote.join('\n') });
                i++;
                continue;
            }

            // Skip other directives
            if (line.trim().startsWith('#+')) {
                i++;
                continue;
            }

            // Headings
            const h = line.match(/^(\*{1,3})\s+(.*)$/);
            if (h) {
                result.push({ type: 'h' + h[1].length, content: h[2] });
                i++;
                continue;
            }

            // Checkbox
            const cb = line.match(/^\s*-\s*\[([\sx])\]\s*(.*)$/i);
            if (cb) {
                result.push({ type: 'checkbox', content: cb[2], checked: cb[1] !== ' ' });
                i++;
                continue;
            }

            // Bullet
            const bullet = line.match(/^\s*[-+]\s+(.*)$/);
            if (bullet) {
                result.push({ type: 'bullet', content: bullet[1] });
                i++;
                continue;
            }

            // Empty line
            if (!line.trim()) {
                i++;
                continue;
            }

            // Paragraph
            result.push({ type: 'paragraph', content: line });
            i++;
        }

        return result;
    }

    // Convert blocks to org-mode content
    function toOrgContent() {
        let result = [];
        let num = 1;
        let lastType = null;

        for (const b of blocks) {
            if (b.type !== 'numbered' && lastType === 'numbered') num = 1;

            switch (b.type) {
                case 'h1': result.push('* ' + b.content); break;
                case 'h2': result.push('** ' + b.content); break;
                case 'h3': result.push('*** ' + b.content); break;
                case 'bullet': result.push('- ' + b.content); break;
                case 'numbered': result.push((num++) + '. ' + b.content); break;
                case 'checkbox': result.push('- [' + (b.checked ? 'x' : ' ') + '] ' + b.content); break;
                case 'code':
                    result.push('#+begin_src');
                    result.push(b.content);
                    result.push('#+end_src');
                    break;
                case 'quote':
                    result.push('#+begin_quote');
                    result.push(b.content);
                    result.push('#+end_quote');
                    break;
                default:
                    if (b.content.trim()) result.push(b.content);
            }
            lastType = b.type;
        }

        return result.join('\n');
    }

    // Render blocks
    function renderBlocks() {
        container.innerHTML = '';
        blocks.forEach((block, i) => {
            container.appendChild(createBlockEl(block, i));
        });
    }

    // Create a single block element
    function createBlockEl(block, index) {
        const el = document.createElement('div');
        el.className = 'zen-block';
        el.dataset.type = block.type;
        el.dataset.index = index;

        if (block.type === 'checkbox' && block.checked) {
            el.classList.add('checked');
        }

        // Handle for drag
        const handle = document.createElement('div');
        handle.className = 'zen-block-handle';
        handle.innerHTML = '⋮⋮';
        el.appendChild(handle);

        // Initialize long-press drag
        initDragListeners(el, index);

        // Checkbox input
        if (block.type === 'checkbox') {
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.className = 'zen-block-checkbox';
            cb.checked = block.checked || false;
            cb.onchange = () => {
                blocks[index].checked = cb.checked;
                el.classList.toggle('checked', cb.checked);
                markDirty();
            };
            el.appendChild(cb);
        }

        // Editable content
        const content = document.createElement('div');
        content.className = 'zen-block-content';
        content.contentEditable = true;
        content.dataset.type = block.type;
        content.textContent = block.content;
        content.dataset.placeholder = getPlaceholder(block.type);

        bindBlockEvents(content, index);
        el.appendChild(content);

        return el;
    }

    function getPlaceholder(type) {
        const p = {
            paragraph: '', h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3',
            bullet: 'List item', checkbox: 'To-do', quote: 'Quote', code: 'Code'
        };
        return p[type] || '';
    }

    // Block event handlers
    function bindBlockEvents(el, index) {
        el.addEventListener('input', () => {
            blocks[index].content = el.textContent;
            markDirty();
            hideSlashMenu();
        });

        el.addEventListener('focus', () => {
            activeBlockIndex = index;
            document.querySelectorAll('.zen-block').forEach(b => b.classList.remove('focused'));
            el.closest('.zen-block').classList.add('focused');
        });

        el.addEventListener('blur', () => {
            el.closest('.zen-block').classList.remove('focused');
        });

        el.addEventListener('keydown', e => handleKeyDown(e, index));

        el.addEventListener('paste', e => {
            e.preventDefault();
            const text = e.clipboardData.getData('text/plain');
            document.execCommand('insertText', false, text);
        });

        // Swipe gestures for lists
        let touchStartX = 0;
        let touchStartY = 0;

        el.addEventListener('touchstart', e => {
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
        }, { passive: true });

        el.addEventListener('touchend', e => {
            if (!el.textContent.trim()) return;
            
            const touchEndX = e.changedTouches[0].clientX;
            const touchEndY = e.changedTouches[0].clientY;
            const deltaX = touchEndX - touchStartX;
            const deltaY = touchEndY - touchStartY;
            
            // Only consider horizontal swipes
            if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 50) {
                if (blocks[index].type === 'bullet') {
                    e.preventDefault();
                    if (deltaX > 0) {
                        // Right swipe - indent
                        indentListItem(index);
                    } else if (deltaX < 0) {
                        // Left swipe - outdent
                        outdentListItem(index);
                    }
                }
            }
        });
    }

    function indentListItem(index) {
        // For now, just add visual indentation (in a real implementation, 
        // you might want to actually change the data structure)
        const blockEl = container.querySelector(`[data-index="${index}"]`);
        if (blockEl) {
            const content = blockEl.querySelector('.zen-block-content');
            if (content && !content.textContent.startsWith('  ')) {
                content.textContent = '  ' + content.textContent;
                blocks[index].content = content.textContent;
                markDirty();
            }
        }
    }

    function outdentListItem(index) {
        const blockEl = container.querySelector(`[data-index="${index}"]`);
        if (blockEl) {
            const content = blockEl.querySelector('.zen-block-content');
            if (content && content.textContent.startsWith('  ')) {
                content.textContent = content.textContent.substring(2);
                blocks[index].content = content.textContent;
                markDirty();
            }
        }
    }

    function handleKeyDown(e, index) {
        const el = e.target;
        const text = el.textContent;

        // Detect org-mode syntax at start of line
        if (e.key === ' ') {
            // Always try to detect syntax when space is pressed
            detectAndConvertSyntax(index, text + ' ');
        }

        // Enter handling - two enters creates new block
        if (e.key === 'Enter' && !e.shiftKey) {
            if (blocks[index].type === 'code') return; // Allow newlines in code

            e.preventDefault();
            const sel = window.getSelection();
            const range = sel.getRangeAt(0);
            const before = text.substring(0, range.startOffset);
            const after = text.substring(range.startOffset);

            // If this is an empty line after a list item, convert to paragraph
            if (before === '' && after === '' && ['bullet', 'checkbox'].includes(blocks[index].type)) {
                blocks[index].type = 'paragraph';
                blocks[index].content = '';
                renderBlocks();
                focusBlock(index);
                return;
            }

            blocks[index].content = before;

            // Check if we're at the end of a line to create new block
            if (range.startOffset === text.length) {
                let newType = 'paragraph';
                if (['bullet', 'checkbox'].includes(blocks[index].type)) {
                    if (before.trim() !== '') {
                        newType = blocks[index].type;
                    }
                }

                const newBlock = { type: newType, content: after };
                if (newType === 'checkbox') newBlock.checked = false;
                blocks.splice(index + 1, 0, newBlock);

                renderBlocks();
                focusBlock(index + 1);
                markDirty();
            } else {
                // Just insert a newline within the block
                document.execCommand('insertText', false, '\n');
            }
        }

        // Backspace at start
        if (e.key === 'Backspace') {
            const sel = window.getSelection();
            if (sel.rangeCount > 0) {
                const range = sel.getRangeAt(0);
                if (range.startOffset === 0 && range.endOffset === 0) {
                    e.preventDefault();

                    if (blocks[index].type !== 'paragraph') {
                        blocks[index].type = 'paragraph';
                        renderBlocks();
                        focusBlock(index);
                        return;
                    }

                    if (index > 0) {
                        const prev = blocks[index - 1].content;
                        blocks[index - 1].content = prev + text;
                        blocks.splice(index, 1);
                        renderBlocks();
                        focusBlock(index - 1, prev.length);
                        markDirty();
                    }
                }
            }
        }

        // Delete key at end - merge with next block
        if (e.key === 'Delete') {
            const sel = window.getSelection();
            if (sel.rangeCount > 0) {
                const range = sel.getRangeAt(0);
                // Check if cursor is at the end of the content
                if (range.startOffset === text.length && range.endOffset === text.length) {
                    // Check if there's a next block to merge with
                    if (index < blocks.length - 1) {
                        e.preventDefault();
                        const curContent = blocks[index].content;
                        const nextContent = blocks[index + 1].content;
                        blocks[index].content = curContent + nextContent;
                        blocks.splice(index + 1, 1);
                        renderBlocks();
                        focusBlock(index, curContent.length);
                        markDirty();
                    }
                }
            }
        }

        // Arrow navigation
        if (e.key === 'ArrowUp') {
            const sel = window.getSelection();
            if (sel.rangeCount > 0 && sel.getRangeAt(0).startOffset === 0 && index > 0) {
                e.preventDefault();
                focusBlock(index - 1, -1);
            }
        }

        if (e.key === 'ArrowDown') {
            const sel = window.getSelection();
            if (sel.rangeCount > 0 && sel.getRangeAt(0).endOffset === text.length && index < blocks.length - 1) {
                e.preventDefault();
                focusBlock(index + 1, 0);
            }
        }

        // Tab - indent/outdent for lists
        if (e.key === 'Tab') {
            if (['bullet', 'checkbox'].includes(blocks[index].type)) {
                e.preventDefault();
                if (e.shiftKey) {
                    // Shift+Tab - outdent
                    if (blocks[index].content.startsWith('  ')) {
                        saveHistory();
                        blocks[index].content = blocks[index].content.substring(2);
                        renderBlocks();
                        focusBlock(index);
                        markDirty();
                    }
                } else {
                    // Tab - indent
                    saveHistory();
                    blocks[index].content = '  ' + blocks[index].content;
                    renderBlocks();
                    focusBlock(index);
                    markDirty();
                }
            }
        }

        // Escape
        if (e.key === 'Escape') {
            hideSlashMenu();
            hideBlockMenu();
        }
    }

    function detectAndConvertSyntax(index, text) {
        // console.log('detectAndConvertSyntax called with:', text);
        // Heading detection
        if (text.startsWith('* ')) {
            // console.log('Converting to h1');
            blocks[index].type = 'h1';
            blocks[index].content = text.substring(2);
            renderBlocks();
            focusBlock(index);
            markDirty();
            return;
        }
        
        if (text.startsWith('** ')) {
            blocks[index].type = 'h2';
            blocks[index].content = text.substring(3);
            renderBlocks();
            focusBlock(index);
            markDirty();
            return;
        }
        
        if (text.startsWith('*** ')) {
            blocks[index].type = 'h3';
            blocks[index].content = text.substring(4);
            renderBlocks();
            focusBlock(index);
            markDirty();
            return;
        }
        
        // Bullet list detection
        if (text.startsWith('- ')) {
            blocks[index].type = 'bullet';
            blocks[index].content = text.substring(2);
            renderBlocks();
            focusBlock(index);
            markDirty();
            return;
        }
        
        // Checkbox detection
        if (text.startsWith('- [ ] ')) {
            blocks[index].type = 'checkbox';
            blocks[index].checked = false;
            blocks[index].content = text.substring(6);
            renderBlocks();
            focusBlock(index);
            markDirty();
            return;
        }
        
        if (text.startsWith('- [x] ') || text.startsWith('- [X] ')) {
            blocks[index].type = 'checkbox';
            blocks[index].checked = true;
            blocks[index].content = text.substring(6);
            renderBlocks();
            focusBlock(index);
            markDirty();
            return;
        }
    }

    function focusBlock(index, cursorPos = 0) {
        setTimeout(() => {
            const block = container.querySelector(`[data-index="${index}"]`);
            if (block) {
                const content = block.querySelector('.zen-block-content');
                if (content) {
                    content.focus();
                    const sel = window.getSelection();
                    const range = document.createRange();
                    
                    if (content.childNodes.length > 0) {
                        const text = content.childNodes[0];
                        if (text.nodeType === Node.TEXT_NODE) {
                            const pos = cursorPos === -1 ? text.length : Math.min(cursorPos, text.length);
                            range.setStart(text, pos);
                            range.collapse(true);
                        } else {
                            // Non-text node, collapse at start
                            range.selectNodeContents(content);
                            range.collapse(cursorPos !== -1);
                        }
                    } else {
                        // Empty content - place cursor at start
                        range.selectNodeContents(content);
                        range.collapse(true);
                    }
                    
                    sel.removeAllRanges();
                    sel.addRange(range);
                }
            }
        }, 0);
    }

    // Slash menu
    function showSlashMenu(el, index) {
        hideSlashMenu();
        
        slashMenu = document.createElement('div');
        slashMenu.className = 'zen-slash-menu zen-menu';
        slashMenu.innerHTML = blockMenu.querySelector('.zen-menu-inner').innerHTML;
        slashMenu.style.visibility = 'visible';
        slashMenu.style.opacity = '1';
        slashMenu.style.transform = 'none';
        slashMenu.style.position = 'absolute';
        slashMenu.style.left = '0';
        slashMenu.style.top = '100%';
        slashMenu.style.marginTop = '4px';
        
        el.closest('.zen-block').style.position = 'relative';
        el.closest('.zen-block').appendChild(slashMenu);

        slashMenu.querySelectorAll('.zen-menu-item').forEach(item => {
            item.addEventListener('click', () => {
                changeBlockType(index, item.dataset.type);
                hideSlashMenu();
            });
        });

        // Focus first item
        slashMenu.querySelector('.zen-menu-item')?.focus();
    }

    function hideSlashMenu() {
        if (slashMenu) {
            slashMenu.remove();
            slashMenu = null;
        }
    }

    function changeBlockType(index, type) {
        blocks[index].type = type;
        if (type === 'checkbox') blocks[index].checked = false;
        renderBlocks();
        focusBlock(index);
        markDirty();
    }

    function addBlock(type = 'paragraph') {
        const newBlock = { type, content: '' };
        if (type === 'checkbox') newBlock.checked = false;
        blocks.splice(activeBlockIndex + 1, 0, newBlock);
        renderBlocks();
        focusBlock(activeBlockIndex + 1);
        markDirty();
    }

    // Block menu (floating button)
    function showBlockMenu() {
        blockMenu.classList.add('visible');
        addBlockBtn.classList.add('rotated');
    }

    function hideBlockMenu() {
        blockMenu.classList.remove('visible');
        addBlockBtn.classList.remove('rotated');
    }

    function toggleBlockMenu() {
        if (blockMenu.classList.contains('visible')) {
            hideBlockMenu();
        } else {
            showBlockMenu();
        }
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

    // Save history for undo/redo
    function saveHistory() {
        // Remove any future history if we're not at the end
        if (historyIndex < history.length - 1) {
            history = history.slice(0, historyIndex + 1);
        }
        
        // Save current state
        history.push({
            blocks: JSON.parse(JSON.stringify(blocks)),
            activeBlockIndex: activeBlockIndex
        });
        
        // Limit history size
        if (history.length > HISTORY_LIMIT) {
            history.shift();
        }
        
        historyIndex = history.length - 1;
        updateUndoRedoButtons();
    }
    
    // Update undo/redo button states
    function updateUndoRedoButtons() {
        const undoBtn = document.querySelector('[data-action="undo"]');
        const redoBtn = document.querySelector('[data-action="redo"]');
        if (undoBtn) {
            undoBtn.classList.toggle('disabled', historyIndex <= 0);
        }
        if (redoBtn) {
            redoBtn.classList.toggle('disabled', historyIndex >= history.length - 1);
        }
    }
    
    // Undo
    function undo() {
        // console.log('Undo called, historyIndex:', historyIndex, 'history.length:', history.length);
        if (historyIndex > 0) {
            historyIndex--;
            const state = history[historyIndex];
            // console.log('Restoring state from history index:', historyIndex);
            blocks = JSON.parse(JSON.stringify(state.blocks));
            activeBlockIndex = state.activeBlockIndex;
            renderBlocks();
            focusBlock(activeBlockIndex);
            // Mark dirty without saving to history again
            isDirty = true;
            saveStatus.textContent = 'Unsaved changes';
            saveStatus.className = 'zen-status';
            updateUndoRedoButtons();
        }
    }
    
    // Redo
    function redo() {
        if (historyIndex < history.length - 1) {
            historyIndex++;
            const state = history[historyIndex];
            blocks = JSON.parse(JSON.stringify(state.blocks));
            activeBlockIndex = state.activeBlockIndex;
            renderBlocks();
            focusBlock(activeBlockIndex);
            // Mark dirty without saving to history again
            isDirty = true;
            saveStatus.textContent = 'Unsaved changes';
            saveStatus.className = 'zen-status';
            updateUndoRedoButtons();
        }
    }
    
    // Save
    function markDirty() {
        isDirty = true;
        saveStatus.textContent = 'Unsaved changes';
        saveStatus.className = 'zen-status';
        saveHistory();
    }

    async function save() {
        saveStatus.textContent = 'Saving...';
        saveStatus.className = 'zen-status saving';

        const formData = new FormData();
        formData.append('title', titleInput.value);
        formData.append('tags', tags.join(', '));
        formData.append('body', toOrgContent());

        try {
            const res = await fetch(`/note/${NOTE_ID}/save`, {
                method: 'POST',
                body: formData
            });

            if (res.ok) {
                isDirty = false;
                saveStatus.textContent = 'Saved';
                saveStatus.className = 'zen-status saved';
                setTimeout(() => {
                    if (!isDirty) {
                        saveStatus.textContent = 'Draft';
                        saveStatus.className = 'zen-status';
                    }
                }, 2000);
            } else {
                saveStatus.textContent = 'Error saving';
                saveStatus.className = 'zen-status';
            }
        } catch (err) {
            saveStatus.textContent = 'Error saving';
            saveStatus.className = 'zen-status';
        }
    }

    // Long-press drag reordering
    function initDragListeners(blockEl, index) {
        const LONG_PRESS_DURATION = 400;

        function startLongPress(clientY) {
            dragState.longPressTimer = setTimeout(() => {
                startDrag(blockEl, index, clientY);
            }, LONG_PRESS_DURATION);
        }

        function cancelLongPress() {
            if (dragState.longPressTimer) {
                clearTimeout(dragState.longPressTimer);
                dragState.longPressTimer = null;
            }
        }

        // Touch events
        blockEl.addEventListener('touchstart', e => {
            if (e.target.closest('.zen-block-content')) {
                // Don't start drag when touching editable content
                return;
            }
            const touch = e.touches[0];
            dragState.startY = touch.clientY;
            startLongPress(touch.clientY);
        }, { passive: true });

        blockEl.addEventListener('touchmove', e => {
            if (dragState.active) {
                e.preventDefault();
                const touch = e.touches[0];
                moveDrag(touch.clientY);
            } else {
                // Cancel if moved too much before long press triggers
                const touch = e.touches[0];
                if (Math.abs(touch.clientY - dragState.startY) > 10) {
                    cancelLongPress();
                }
            }
        }, { passive: false });

        blockEl.addEventListener('touchend', () => {
            cancelLongPress();
            if (dragState.active) {
                endDrag();
            }
        });

        blockEl.addEventListener('touchcancel', () => {
            cancelLongPress();
            if (dragState.active) {
                cancelDrag();
            }
        });

        // Mouse events (for desktop long-press)
        blockEl.addEventListener('mousedown', e => {
            if (e.target.closest('.zen-block-content')) return;
            if (e.button !== 0) return;
            dragState.startY = e.clientY;
            startLongPress(e.clientY);
        });

        document.addEventListener('mousemove', e => {
            if (dragState.active && dragState.draggedIndex === index) {
                moveDrag(e.clientY);
            } else if (dragState.longPressTimer) {
                if (Math.abs(e.clientY - dragState.startY) > 10) {
                    cancelLongPress();
                }
            }
        });

        document.addEventListener('mouseup', () => {
            cancelLongPress();
            if (dragState.active && dragState.draggedIndex === index) {
                endDrag();
            }
        });
    }

    function startDrag(blockEl, index, clientY) {
        dragState.active = true;
        dragState.draggedIndex = index;
        dragState.draggedEl = blockEl;
        dragState.currentY = clientY;

        // Calculate all block positions
        dragState.blockPositions = [];
        container.querySelectorAll('.zen-block').forEach((el, i) => {
            const rect = el.getBoundingClientRect();
            dragState.blockPositions.push({
                index: i,
                top: rect.top,
                bottom: rect.bottom,
                height: rect.height,
                midY: rect.top + rect.height / 2
            });
        });

        // Style the dragged element
        const rect = blockEl.getBoundingClientRect();
        blockEl.classList.add('dragging');
        blockEl.style.position = 'fixed';
        blockEl.style.top = rect.top + 'px';
        blockEl.style.left = rect.left + 'px';
        blockEl.style.width = rect.width + 'px';
        blockEl.style.zIndex = '1000';

        // Create placeholder
        dragState.placeholder = document.createElement('div');
        dragState.placeholder.className = 'zen-block-placeholder';
        dragState.placeholder.style.height = rect.height + 'px';
        blockEl.parentNode.insertBefore(dragState.placeholder, blockEl);

        // Haptic feedback
        if (navigator.vibrate) {
            navigator.vibrate(50);
        }

        document.body.style.userSelect = 'none';
    }

    function moveDrag(clientY) {
        if (!dragState.active || !dragState.draggedEl) return;

        const deltaY = clientY - dragState.currentY;
        const currentTop = parseFloat(dragState.draggedEl.style.top);
        dragState.draggedEl.style.top = (currentTop + deltaY) + 'px';
        dragState.currentY = clientY;

        // Find where to insert placeholder
        const draggedRect = dragState.draggedEl.getBoundingClientRect();
        const draggedMidY = draggedRect.top + draggedRect.height / 2;

        let insertBeforeIndex = -1;
        for (let i = 0; i < dragState.blockPositions.length; i++) {
            if (i === dragState.draggedIndex) continue;
            const pos = dragState.blockPositions[i];
            if (draggedMidY < pos.midY) {
                insertBeforeIndex = i;
                break;
            }
        }

        // Move placeholder
        const allBlocks = container.querySelectorAll('.zen-block:not(.dragging)');
        if (insertBeforeIndex === -1) {
            // Append at end
            if (dragState.placeholder.nextSibling !== null) {
                container.appendChild(dragState.placeholder);
            }
        } else {
            const targetBlock = allBlocks[insertBeforeIndex > dragState.draggedIndex ? insertBeforeIndex - 1 : insertBeforeIndex];
            if (targetBlock && dragState.placeholder.nextSibling !== targetBlock) {
                container.insertBefore(dragState.placeholder, targetBlock);
            }
        }
    }

    function endDrag() {
        if (!dragState.active) return;

        // Find new position based on placeholder
        const allElements = Array.from(container.children);
        const placeholderIndex = allElements.indexOf(dragState.placeholder);
        let newIndex = placeholderIndex;

        // Adjust for the fact dragged element is still in DOM
        if (dragState.draggedIndex < placeholderIndex) {
            newIndex--;
        }

        // Move block in array
        if (newIndex !== dragState.draggedIndex && newIndex >= 0) {
            const [movedBlock] = blocks.splice(dragState.draggedIndex, 1);
            blocks.splice(newIndex, 0, movedBlock);
            markDirty();
        }

        // Cleanup
        cleanupDrag();
        renderBlocks();
    }

    function cancelDrag() {
        cleanupDrag();
        renderBlocks();
    }

    function cleanupDrag() {
        if (dragState.draggedEl) {
            dragState.draggedEl.classList.remove('dragging');
            dragState.draggedEl.style.position = '';
            dragState.draggedEl.style.top = '';
            dragState.draggedEl.style.left = '';
            dragState.draggedEl.style.width = '';
            dragState.draggedEl.style.zIndex = '';
        }
        if (dragState.placeholder && dragState.placeholder.parentNode) {
            dragState.placeholder.parentNode.removeChild(dragState.placeholder);
        }
        document.body.style.userSelect = '';
        dragState.active = false;
        dragState.draggedEl = null;
        dragState.placeholder = null;
        dragState.draggedIndex = -1;
    }

    // Event bindings
    function bindEvents() {
        // Save button
        saveBtn.addEventListener('click', save);

        // Ctrl+S to save
        document.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                save();
            }
        });

        // Title changes
        titleInput.addEventListener('input', markDirty);

        // Tags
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

        // Add block button
        addBlockBtn.addEventListener('click', toggleBlockMenu);

        // Toolbar buttons
        // console.log('Attaching toolbar button listeners');
        document.querySelectorAll('.zen-toolbar-btn[data-type]').forEach(btn => {
            // console.log('Attaching listener to button:', btn.dataset.type);
            btn.addEventListener('click', () => {
                // console.log('Toolbar button clicked:', btn.dataset.type);
                const type = btn.dataset.type;
                // console.log('About to call changeBlockTypeTo with:', type);
                try {
                    changeBlockTypeTo(type);
                    // console.log('changeBlockTypeTo completed');
                } catch (e) {
                    console.error('Error in changeBlockTypeTo:', e);
                }
            });
        });
        
        // Action buttons (undo, redo, indent, outdent)
        document.querySelectorAll('.zen-toolbar-btn[data-action]').forEach(btn => {
            // console.log('Attaching listener to action button:', btn.dataset.action);
            btn.addEventListener('click', () => {
                // console.log('Action button clicked:', btn.dataset.action);
                const action = btn.dataset.action;
                switch (action) {
                    case 'undo':
                        undo();
                        break;
                    case 'redo':
                        redo();
                        break;
                    case 'indent':
                        indentBlock();
                        break;
                    case 'outdent':
                        outdentBlock();
                        break;
                }
            });
        });

        // Block menu items
        blockMenu.querySelectorAll('.zen-menu-item').forEach(item => {
            item.addEventListener('click', () => {
                addBlock(item.dataset.type);
                hideBlockMenu();
            });
        });

        // Click outside to close menus
        document.addEventListener('click', e => {
            if (!blockMenu.contains(e.target) && !addBlockBtn.contains(e.target)) {
                hideBlockMenu();
            }
        });

        // Warn before leaving with unsaved changes
        window.addEventListener('beforeunload', e => {
            if (isDirty) {
                e.preventDefault();
                e.returnValue = '';
            }
        });

        // Handle mobile keyboard showing/hiding
        const toolbar = document.querySelector('.zen-bottom-toolbar');
        if (toolbar && window.visualViewport) {
            const updateToolbarPosition = () => {
                const viewport = window.visualViewport;
                const offsetBottom = window.innerHeight - viewport.height - viewport.offsetTop;
                toolbar.style.bottom = offsetBottom + 'px';
            };
            window.visualViewport.addEventListener('resize', updateToolbarPosition);
            window.visualViewport.addEventListener('scroll', updateToolbarPosition);
        }
    }

    // Change the type of the current block
    function changeBlockTypeTo(type) {
        // console.log('changeBlockTypeTo called:', type, 'activeBlockIndex:', activeBlockIndex, 'blocks.length:', blocks.length);
        if (blocks.length === 0) {
            // console.log('No blocks, returning');
            return;
        }
        
        const block = blocks[activeBlockIndex];
        if (!block) {
            // console.log('No block at index', activeBlockIndex);
            return;
        }
        const oldType = block.type;
        // console.log('Changing block from', oldType, 'to', type);
        
        // Don't do anything if already the same type
        if (oldType === type) {
            // console.log('Already same type, returning');
            return;
        }
        
        // Save history before change
        saveHistory();
        
        block.type = type;
        
        // Reset checkbox state if needed
        if (type === 'checkbox') {
            block.checked = block.checked || false;
        } else if (oldType === 'checkbox' && type !== 'checkbox') {
            delete block.checked;
        }
        
        renderBlocks();
        focusBlock(activeBlockIndex);
        markDirty();
    }
    
    // Indent the current block (for lists)
    function indentBlock() {
        if (blocks.length === 0) return;
        
        const block = blocks[activeBlockIndex];
        if (['bullet', 'checkbox'].includes(block.type)) {
            saveHistory();
            block.content = '  ' + block.content;
            renderBlocks();
            focusBlock(activeBlockIndex);
            markDirty();
        }
    }
    
    // Outdent the current block (for lists)
    function outdentBlock() {
        if (blocks.length === 0) return;
        
        const block = blocks[activeBlockIndex];
        if (['bullet', 'checkbox'].includes(block.type) && block.content.startsWith('  ')) {
            saveHistory();
            block.content = block.content.substring(2);
            renderBlocks();
            focusBlock(activeBlockIndex);
            markDirty();
        }
    }

    // Start
    init();
})();