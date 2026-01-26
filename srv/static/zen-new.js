// Zen Editor for New Notes
(function() {
    'use strict';

    const container = document.getElementById('editor-container');
    const tagsInput = document.getElementById('tags-input');
    const tagsList = document.getElementById('tags-list');
    const tagsHidden = document.getElementById('tags-hidden');
    const addBlockBtn = document.getElementById('add-block-btn');
    const blockMenu = document.getElementById('block-menu');
    const form = document.getElementById('new-note-form');
    const bodyInput = document.getElementById('body-input');

    let blocks = [{ type: 'paragraph', content: '' }];
    let tags = [];
    let activeBlockIndex = 0;
    let slashMenu = null;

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
    renderBlocks();
    bindEvents();
    focusBlock(0);

    // Parse org content (same as edit page)
    function parseOrgContent(content) {
        if (!content || !content.trim()) return [];
        const lines = content.split('\n');
        const result = [];
        let i = 0;

        while (i < lines.length) {
            const line = lines[i];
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
            if (line.trim().startsWith('#+')) { i++; continue; }
            const h = line.match(/^(\*{1,3})\s+(.*)$/);
            if (h) { result.push({ type: 'h' + h[1].length, content: h[2] }); i++; continue; }
            const cb = line.match(/^\s*-\s*\[([\sx])\]\s*(.*)$/i);
            if (cb) { result.push({ type: 'checkbox', content: cb[2], checked: cb[1] !== ' ' }); i++; continue; }
            const bullet = line.match(/^\s*[-+]\s+(.*)$/);
            if (bullet) { result.push({ type: 'bullet', content: bullet[1] }); i++; continue; }
            if (!line.trim()) { i++; continue; }
            result.push({ type: 'paragraph', content: line });
            i++;
        }
        return result;
    }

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
                case 'code': result.push('#+begin_src'); result.push(b.content); result.push('#+end_src'); break;
                case 'quote': result.push('#+begin_quote'); result.push(b.content); result.push('#+end_quote'); break;
                default: if (b.content.trim()) result.push(b.content);
            }
            lastType = b.type;
        }
        return result.join('\n');
    }

    function renderBlocks() {
        container.innerHTML = '';
        blocks.forEach((block, i) => {
            container.appendChild(createBlockEl(block, i));
        });
    }

    function createBlockEl(block, index) {
        const el = document.createElement('div');
        el.className = 'zen-block';
        el.dataset.type = block.type;
        el.dataset.index = index;
        if (block.type === 'checkbox' && block.checked) el.classList.add('checked');

        const handle = document.createElement('div');
        handle.className = 'zen-block-handle';
        handle.innerHTML = '⋮⋮';
        el.appendChild(handle);

        initDragListeners(el, index);

        if (block.type === 'checkbox') {
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.className = 'zen-block-checkbox';
            cb.checked = block.checked || false;
            cb.onchange = () => {
                blocks[index].checked = cb.checked;
                el.classList.toggle('checked', cb.checked);
            };
            el.appendChild(cb);
        }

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

    function bindBlockEvents(el, index) {
        el.addEventListener('input', () => {
            blocks[index].content = el.textContent;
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
    }

    function handleKeyDown(e, index) {
        const el = e.target;
        const text = el.textContent;

        if (e.key === '/' && text === '') {
            setTimeout(() => {
                if (el.textContent === '/') {
                    el.textContent = '';
                    blocks[index].content = '';
                    showSlashMenu(el, index);
                }
            }, 0);
            return;
        }

        if (e.key === 'Enter' && !e.shiftKey) {
            if (blocks[index].type === 'code') return;
            e.preventDefault();
            const sel = window.getSelection();
            const range = sel.getRangeAt(0);
            const before = text.substring(0, range.startOffset);
            const after = text.substring(range.startOffset);
            blocks[index].content = before;
            let newType = 'paragraph';
            if (['bullet', 'checkbox'].includes(blocks[index].type)) {
                if (before.trim() === '') {
                    blocks[index].type = 'paragraph';
                    renderBlocks();
                    focusBlock(index);
                    return;
                }
                newType = blocks[index].type;
            }
            const newBlock = { type: newType, content: after };
            if (newType === 'checkbox') newBlock.checked = false;
            blocks.splice(index + 1, 0, newBlock);
            renderBlocks();
            focusBlock(index + 1);
        }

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
                    }
                }
            }
        }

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

        if (e.key === 'Escape') {
            hideSlashMenu();
            hideBlockMenu();
        }
    }

    function focusBlock(index, cursorPos = 0) {
        setTimeout(() => {
            const block = container.querySelector(`[data-index="${index}"]`);
            if (block) {
                const content = block.querySelector('.zen-block-content');
                if (content) {
                    content.focus();
                    if (content.childNodes.length > 0) {
                        const text = content.childNodes[0];
                        if (text.nodeType === Node.TEXT_NODE) {
                            const pos = cursorPos === -1 ? text.length : Math.min(cursorPos, text.length);
                            const range = document.createRange();
                            range.setStart(text, pos);
                            range.collapse(true);
                            const sel = window.getSelection();
                            sel.removeAllRanges();
                            sel.addRange(range);
                        }
                    }
                }
            }
        }, 0);
    }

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
        slashMenu.querySelector('.zen-menu-item')?.focus();
    }

    function hideSlashMenu() {
        if (slashMenu) { slashMenu.remove(); slashMenu = null; }
    }

    function changeBlockType(index, type) {
        blocks[index].type = type;
        if (type === 'checkbox') blocks[index].checked = false;
        renderBlocks();
        focusBlock(index);
    }

    function addBlock(type = 'paragraph') {
        const newBlock = { type, content: '' };
        if (type === 'checkbox') newBlock.checked = false;
        blocks.splice(activeBlockIndex + 1, 0, newBlock);
        renderBlocks();
        focusBlock(activeBlockIndex + 1);
    }

    function showBlockMenu() {
        blockMenu.classList.add('visible');
        addBlockBtn.classList.add('rotated');
    }

    function hideBlockMenu() {
        blockMenu.classList.remove('visible');
        addBlockBtn.classList.remove('rotated');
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
        tagsHidden.value = tags.join(', ');
    }

    function addTag(tag) {
        tag = tag.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (tag && !tags.includes(tag)) {
            tags.push(tag);
            renderTags();
        }
    }

    function removeTag(index) {
        tags.splice(index, 1);
        renderTags();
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

        blockEl.addEventListener('touchstart', e => {
            if (e.target.closest('.zen-block-content')) return;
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
                const touch = e.touches[0];
                if (Math.abs(touch.clientY - dragState.startY) > 10) {
                    cancelLongPress();
                }
            }
        }, { passive: false });

        blockEl.addEventListener('touchend', () => {
            cancelLongPress();
            if (dragState.active) endDrag();
        });

        blockEl.addEventListener('touchcancel', () => {
            cancelLongPress();
            if (dragState.active) cancelDrag();
        });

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
                if (Math.abs(e.clientY - dragState.startY) > 10) cancelLongPress();
            }
        });

        document.addEventListener('mouseup', () => {
            cancelLongPress();
            if (dragState.active && dragState.draggedIndex === index) endDrag();
        });
    }

    function startDrag(blockEl, index, clientY) {
        dragState.active = true;
        dragState.draggedIndex = index;
        dragState.draggedEl = blockEl;
        dragState.currentY = clientY;

        dragState.blockPositions = [];
        container.querySelectorAll('.zen-block').forEach((el, i) => {
            const rect = el.getBoundingClientRect();
            dragState.blockPositions.push({ index: i, top: rect.top, bottom: rect.bottom, height: rect.height, midY: rect.top + rect.height / 2 });
        });

        const rect = blockEl.getBoundingClientRect();
        blockEl.classList.add('dragging');
        blockEl.style.position = 'fixed';
        blockEl.style.top = rect.top + 'px';
        blockEl.style.left = rect.left + 'px';
        blockEl.style.width = rect.width + 'px';
        blockEl.style.zIndex = '1000';

        dragState.placeholder = document.createElement('div');
        dragState.placeholder.className = 'zen-block-placeholder';
        dragState.placeholder.style.height = rect.height + 'px';
        blockEl.parentNode.insertBefore(dragState.placeholder, blockEl);

        if (navigator.vibrate) navigator.vibrate(50);
        document.body.style.userSelect = 'none';
    }

    function moveDrag(clientY) {
        if (!dragState.active || !dragState.draggedEl) return;
        const deltaY = clientY - dragState.currentY;
        const currentTop = parseFloat(dragState.draggedEl.style.top);
        dragState.draggedEl.style.top = (currentTop + deltaY) + 'px';
        dragState.currentY = clientY;

        const draggedRect = dragState.draggedEl.getBoundingClientRect();
        const draggedMidY = draggedRect.top + draggedRect.height / 2;

        let insertBeforeIndex = -1;
        for (let i = 0; i < dragState.blockPositions.length; i++) {
            if (i === dragState.draggedIndex) continue;
            if (draggedMidY < dragState.blockPositions[i].midY) {
                insertBeforeIndex = i;
                break;
            }
        }

        const allBlocks = container.querySelectorAll('.zen-block:not(.dragging)');
        if (insertBeforeIndex === -1) {
            if (dragState.placeholder.nextSibling !== null) container.appendChild(dragState.placeholder);
        } else {
            const targetBlock = allBlocks[insertBeforeIndex > dragState.draggedIndex ? insertBeforeIndex - 1 : insertBeforeIndex];
            if (targetBlock && dragState.placeholder.nextSibling !== targetBlock) {
                container.insertBefore(dragState.placeholder, targetBlock);
            }
        }
    }

    function endDrag() {
        if (!dragState.active) return;
        const allElements = Array.from(container.children);
        const placeholderIndex = allElements.indexOf(dragState.placeholder);
        let newIndex = placeholderIndex;
        if (dragState.draggedIndex < placeholderIndex) newIndex--;

        if (newIndex !== dragState.draggedIndex && newIndex >= 0) {
            const [movedBlock] = blocks.splice(dragState.draggedIndex, 1);
            blocks.splice(newIndex, 0, movedBlock);
        }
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

    function bindEvents() {
        addBlockBtn.addEventListener('click', () => {
            if (blockMenu.classList.contains('visible')) {
                hideBlockMenu();
            } else {
                showBlockMenu();
            }
        });

        blockMenu.querySelectorAll('.zen-menu-item').forEach(item => {
            item.addEventListener('click', () => {
                addBlock(item.dataset.type);
                hideBlockMenu();
            });
        });

        document.addEventListener('click', e => {
            if (!blockMenu.contains(e.target) && !addBlockBtn.contains(e.target)) {
                hideBlockMenu();
            }
        });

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

        form.addEventListener('submit', () => {
            bodyInput.value = toOrgContent();
        });
    }
})();
