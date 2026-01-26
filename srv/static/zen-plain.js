// Zen Plain Editor - Single contenteditable with org-mode awareness
(function() {
    'use strict';

    const container = document.getElementById('editor-container');
    const titleInput = document.getElementById('note-title');
    const tagsInput = document.getElementById('tags-input');
    const tagsList = document.getElementById('tags-list');
    const saveBtn = document.getElementById('save-btn');
    const saveStatus = document.getElementById('save-status');

    let tags = (typeof INITIAL_TAGS !== 'undefined' ? INITIAL_TAGS : []) || [];
    let isDirty = false;
    let lastActiveLine = null;
    
    // Undo/redo handled natively by contenteditable

    function init() {
        if (!container) return;
        
        // Set up single contenteditable
        container.setAttribute('contenteditable', 'true');
        container.setAttribute('spellcheck', 'true');
        container.className = 'zen-plain-editor';
        
        // Load initial content
        const initialBody = (typeof INITIAL_BODY !== 'undefined' ? INITIAL_BODY : '') || '';
        container.innerHTML = orgToHtml(initialBody);
        
        // Set up event listeners
        container.addEventListener('input', onInput);
        container.addEventListener('keydown', onKeyDown);
        container.addEventListener('paste', onPaste);
        
        renderTags();
        bindEvents();
        
        // Focus at end
        container.focus();
        moveCursorToEnd();
        
        // Handle mobile keyboard
        setupMobileKeyboard();
    }

    // Convert org-mode text to styled HTML
    function orgToHtml(org) {
        if (!org.trim()) {
            return '<div class="zen-line" data-type="paragraph"><br></div>';
        }
        
        const lines = org.split('\n');
        return lines.map(line => {
            const { type, content, level } = parseLine(line);
            return createLineHtml(type, content, level);
        }).join('');
    }

    // Parse a single line to determine its type
    function parseLine(line) {
        // Heading: * ** ***
        const headingMatch = line.match(/^(\*{1,3})\s+(.*)$/);
        if (headingMatch) {
            return { 
                type: 'h' + headingMatch[1].length, 
                content: headingMatch[2],
                level: headingMatch[1].length
            };
        }
        
        // Bullet: - or indented -
        const bulletMatch = line.match(/^(\s*)[-+]\s+(.*)$/);
        if (bulletMatch) {
            const indent = Math.floor(bulletMatch[1].length / 2);
            return { type: 'bullet', content: bulletMatch[2], level: indent };
        }
        
        // Checkbox: - [ ] or - [X]
        const checkboxMatch = line.match(/^(\s*)[-+]\s+\[([ xX])\]\s+(.*)$/);
        if (checkboxMatch) {
            const indent = Math.floor(checkboxMatch[1].length / 2);
            const checked = checkboxMatch[2].toLowerCase() === 'x';
            return { type: 'checkbox', content: checkboxMatch[3], level: indent, checked };
        }
        
        // Quote: >
        if (line.startsWith('> ')) {
            return { type: 'quote', content: line.substring(2), level: 0 };
        }
        
        // Code block marker
        if (line.startsWith('#+begin_src') || line.startsWith('#+end_src')) {
            return { type: 'code-marker', content: line, level: 0 };
        }
        
        // Regular paragraph
        return { type: 'paragraph', content: line, level: 0 };
    }

    // Create HTML for a line
    function createLineHtml(type, content, level = 0, checked = false) {
        const indent = level > 0 ? ` style="padding-left: ${level * 24}px"` : '';
        const escaped = escapeHtml(content) || '<br>';
        
        switch (type) {
            case 'h1':
                return `<div class="zen-line zen-h1" data-type="h1"${indent}>${escaped}</div>`;
            case 'h2':
                return `<div class="zen-line zen-h2" data-type="h2"${indent}>${escaped}</div>`;
            case 'h3':
                return `<div class="zen-line zen-h3" data-type="h3"${indent}>${escaped}</div>`;
            case 'bullet':
                return `<div class="zen-line zen-bullet" data-type="bullet" data-level="${level}"${indent}>${escaped}</div>`;
            case 'checkbox':
                const checkedClass = checked ? ' checked' : '';
                return `<div class="zen-line zen-checkbox${checkedClass}" data-type="checkbox" data-level="${level}"${indent}>${escaped}</div>`;
            case 'quote':
                return `<div class="zen-line zen-quote" data-type="quote"${indent}>${escaped}</div>`;
            case 'code-marker':
                return `<div class="zen-line zen-code-marker" data-type="code-marker">${escaped}</div>`;
            default:
                return `<div class="zen-line" data-type="paragraph"${indent}>${escaped}</div>`;
        }
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // Convert HTML back to org-mode
    function htmlToOrg() {
        const lines = container.querySelectorAll('.zen-line');
        const orgLines = [];
        
        lines.forEach(line => {
            const type = line.dataset.type || 'paragraph';
            const level = parseInt(line.dataset.level) || 0;
            const indent = '  '.repeat(level);
            let text = line.textContent || '';
            
            switch (type) {
                case 'h1':
                    orgLines.push('* ' + text);
                    break;
                case 'h2':
                    orgLines.push('** ' + text);
                    break;
                case 'h3':
                    orgLines.push('*** ' + text);
                    break;
                case 'bullet':
                    orgLines.push(indent + '- ' + text);
                    break;
                case 'checkbox':
                    const checked = line.classList.contains('checked') ? 'X' : ' ';
                    orgLines.push(indent + `- [${checked}] ` + text);
                    break;
                case 'quote':
                    orgLines.push('> ' + text);
                    break;
                default:
                    orgLines.push(text);
            }
        });
        
        return orgLines.join('\n');
    }

    function onInput(e) {
        markDirty();
        
        // Re-parse current line to update styling
        requestAnimationFrame(() => {
            updateCurrentLineStyle();
        });
    }

    function updateCurrentLineStyle() {
        const sel = window.getSelection();
        if (!sel.rangeCount) return;
        
        const line = sel.anchorNode?.closest ? 
            sel.anchorNode.closest('.zen-line') : 
            sel.anchorNode?.parentElement?.closest('.zen-line');
        
        if (!line) return;
        
        const text = line.textContent || '';
        const { type, level, checked } = parseLine(text);
        
        // Update line styling
        line.className = 'zen-line';
        line.dataset.type = type;
        
        if (type.startsWith('h')) {
            line.classList.add('zen-' + type);
        } else if (type === 'bullet') {
            line.classList.add('zen-bullet');
            line.dataset.level = level;
            line.style.paddingLeft = (level * 24) + 'px';
        } else if (type === 'checkbox') {
            line.classList.add('zen-checkbox');
            if (checked) line.classList.add('checked');
            line.dataset.level = level;
            line.style.paddingLeft = (level * 24) + 'px';
        } else if (type === 'quote') {
            line.classList.add('zen-quote');
        }
    }

    function onKeyDown(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            insertNewLine();
        } else if (e.key === 'Tab') {
            e.preventDefault();
            if (e.shiftKey) {
                outdentCurrentLine();
            } else {
                indentCurrentLine();
            }
        }
    }

    function insertNewLine() {
        const sel = window.getSelection();
        if (!sel.rangeCount) return;
        
        const range = sel.getRangeAt(0);
        const currentLine = range.startContainer.closest ? 
            range.startContainer.closest('.zen-line') :
            range.startContainer.parentElement?.closest('.zen-line');
        
        if (!currentLine) return;
        
        // Split text at cursor
        const offset = range.startOffset;
        const fullText = currentLine.textContent || '';
        const beforeCursor = fullText.substring(0, offset);
        const afterCursor = fullText.substring(offset);
        
        // Determine type for new line
        const currentType = currentLine.dataset.type;
        let newType = 'paragraph';
        let newLevel = 0;
        let prefix = '';
        
        if (currentType === 'bullet') {
            newType = 'bullet';
            newLevel = parseInt(currentLine.dataset.level) || 0;
            // If current line is empty bullet, convert to paragraph
            if (!beforeCursor.replace(/^[-+]\s*/, '').trim() && !afterCursor.trim()) {
                currentLine.className = 'zen-line';
                currentLine.dataset.type = 'paragraph';
                currentLine.textContent = '';
                return;
            }
        } else if (currentType === 'checkbox') {
            newType = 'checkbox';
            newLevel = parseInt(currentLine.dataset.level) || 0;
        }
        
        // Update current line
        currentLine.textContent = beforeCursor;
        
        // Create new line
        const newLine = document.createElement('div');
        newLine.className = 'zen-line';
        newLine.dataset.type = newType;
        
        if (newType === 'bullet') {
            newLine.classList.add('zen-bullet');
            newLine.dataset.level = newLevel;
            newLine.style.paddingLeft = (newLevel * 24) + 'px';
            newLine.textContent = afterCursor;
        } else if (newType === 'checkbox') {
            newLine.classList.add('zen-checkbox');
            newLine.dataset.level = newLevel;
            newLine.style.paddingLeft = (newLevel * 24) + 'px';
            newLine.textContent = afterCursor;
        } else {
            newLine.textContent = afterCursor || '';
        }
        
        if (!newLine.textContent) {
            newLine.innerHTML = '<br>';
        }
        
        currentLine.after(newLine);
        
        // Move cursor to new line
        const newRange = document.createRange();
        newRange.setStart(newLine.firstChild || newLine, 0);
        newRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(newRange);
        
        markDirty();
    }

    function indentCurrentLine() {
        const line = getCurrentLine();
        if (!line) return;
        
        const type = line.dataset.type;
        if (type === 'bullet' || type === 'checkbox') {
            const level = (parseInt(line.dataset.level) || 0) + 1;
            line.dataset.level = level;
            line.style.paddingLeft = (level * 24) + 'px';
            markDirty();
        }
    }

    function outdentCurrentLine() {
        const line = getCurrentLine();
        if (!line) return;
        
        const type = line.dataset.type;
        if (type === 'bullet' || type === 'checkbox') {
            const level = Math.max(0, (parseInt(line.dataset.level) || 0) - 1);
            line.dataset.level = level;
            line.style.paddingLeft = (level * 24) + 'px';
            markDirty();
        }
    }

    function getCurrentLine() {
        const sel = window.getSelection();
        if (sel.rangeCount) {
            const node = sel.anchorNode;
            let line = null;
            if (node.closest) {
                line = node.closest('.zen-line');
            } else if (node.parentElement) {
                line = node.parentElement.closest('.zen-line');
            }
            if (line) return line;
        }
        // Fall back to last active line (for toolbar clicks)
        return lastActiveLine;
    }

    function onPaste(e) {
        e.preventDefault();
        const text = e.clipboardData.getData('text/plain');
        document.execCommand('insertText', false, text);
    }

    function moveCursorToEnd() {
        const range = document.createRange();
        range.selectNodeContents(container);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    }

    // Tags
    function renderTags() {
        if (!tagsList) return;
        tagsList.innerHTML = tags.map(tag => 
            `<span class="zen-tag">${escapeHtml(tag)}<button type="button" class="zen-tag-remove" data-tag="${escapeHtml(tag)}">&times;</button></span>`
        ).join('');
    }

    function addTag(tag) {
        tag = tag.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (tag && !tags.includes(tag)) {
            tags.push(tag);
            renderTags();
            markDirty();
        }
    }

    function removeTag(tag) {
        tags = tags.filter(t => t !== tag);
        renderTags();
        markDirty();
    }

    function markDirty() {
        isDirty = true;
        if (saveStatus) {
            saveStatus.textContent = 'Unsaved changes';
        }
    }

    function save() {
        const title = titleInput?.value?.trim();
        if (!title) {
            alert('Please enter a title');
            titleInput?.focus();
            return;
        }
        
        const body = htmlToOrg();
        const noteId = typeof NOTE_ID !== 'undefined' ? NOTE_ID : '';
        
        const formData = new FormData();
        formData.append('title', title);
        formData.append('body', body);
        formData.append('tags', tags.join(','));
        
        const url = noteId ? `/note/${noteId}/edit` : '/new';
        
        fetch(url, {
            method: 'POST',
            body: formData
        })
        .then(response => {
            if (response.redirected) {
                window.location.href = response.url;
            } else if (response.ok) {
                isDirty = false;
                if (saveStatus) {
                    saveStatus.textContent = 'Saved';
                    setTimeout(() => {
                        saveStatus.textContent = 'Draft';
                    }, 2000);
                }
            } else {
                throw new Error('Save failed');
            }
        })
        .catch(err => {
            alert('Failed to save: ' + err.message);
        });
    }

    // Toolbar actions
    function insertPrefix(prefix) {
        const line = getCurrentLine();
        if (!line) return;
        
        const text = line.textContent || '';
        line.textContent = prefix + text;
        
        updateCurrentLineStyle();
        markDirty();
        
        // Move cursor after prefix
        const range = document.createRange();
        const textNode = line.firstChild;
        if (textNode) {
            range.setStart(textNode, prefix.length);
            range.collapse(true);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        }
    }

    function setLineType(type) {
        const line = getCurrentLine();
        
        if (!line) {
            
            return;
        }
        
        let text = line.textContent || '';
        
        // Remove existing prefix
        text = text.replace(/^(\*{1,3}|[-+](\s+\[[ xX]\])?)\s+/, '');
        
        // Add new prefix based on type
        switch (type) {
            case 'h1':
                line.textContent = '* ' + text;
                break;
            case 'h2':
                line.textContent = '** ' + text;
                break;
            case 'h3':
                line.textContent = '*** ' + text;
                break;
            case 'bullet':
                line.textContent = '- ' + text;
                break;
            case 'checkbox':
                line.textContent = '- [ ] ' + text;
                break;
            case 'quote':
                line.textContent = '> ' + text;
                break;
            default:
                line.textContent = text;
        }
        
        updateCurrentLineStyle();
        markDirty();
    }

    function toggleCheckbox() {
        const line = getCurrentLine();
        if (!line) return;
        
        if (line.dataset.type === 'checkbox') {
            line.classList.toggle('checked');
            markDirty();
        }
    }

    function bindEvents() {
        // Track active line for toolbar actions
        document.addEventListener('selectionchange', () => {
            const sel = window.getSelection();
            if (sel.rangeCount) {
                const node = sel.anchorNode;
                let line = null;
                if (node && node.nodeType === 3) { // text node
                    line = node.parentElement?.closest('.zen-line');
                } else if (node) {
                    line = node.closest ? node.closest('.zen-line') : null;
                }
                if (line) {
                    lastActiveLine = line;
                    
                }
            }
        });
        
        // Save
        saveBtn?.addEventListener('click', save);
        
        // Ctrl+S
        document.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault();
                save();
            }
        });
        
        // Title changes
        titleInput?.addEventListener('input', markDirty);
        
        // Tags
        tagsInput?.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault();
                addTag(tagsInput.value);
                tagsInput.value = '';
            }
        });
        
        tagsList?.addEventListener('click', e => {
            if (e.target.classList.contains('zen-tag-remove')) {
                removeTag(e.target.dataset.tag);
            }
        });
        
        // Toolbar buttons - prevent focus loss
        document.querySelectorAll('.zen-toolbar-btn').forEach(btn => {
            btn.addEventListener('mousedown', e => e.preventDefault());
        });
        
        document.querySelectorAll('.zen-toolbar-btn[data-type]').forEach(btn => {
            btn.addEventListener('click', () => {
                setLineType(btn.dataset.type);
                container.focus();
            });
        });
        
        document.querySelectorAll('.zen-toolbar-btn[data-action]').forEach(btn => {
            btn.addEventListener('click', () => {
                const action = btn.dataset.action;
                switch (action) {
                    case 'indent':
                        indentCurrentLine();
                        break;
                    case 'outdent':
                        outdentCurrentLine();
                        break;
                    case 'checkbox':
                        toggleCheckbox();
                        break;
                }
                container.focus();
            });
        });
        
        // Block menu (add block button)
        const addBlockBtn = document.getElementById('add-block-btn');
        const blockMenu = document.getElementById('block-menu');
        
        addBlockBtn?.addEventListener('click', () => {
            blockMenu?.classList.toggle('visible');
        });
        
        blockMenu?.querySelectorAll('.zen-menu-item').forEach(item => {
            item.addEventListener('click', () => {
                setLineType(item.dataset.type);
                blockMenu.classList.remove('visible');
                container.focus();
            });
        });
        
        // Close menu on outside click
        document.addEventListener('click', e => {
            if (!e.target.closest('#block-menu') && !e.target.closest('#add-block-btn')) {
                blockMenu?.classList.remove('visible');
            }
        });
        
        // Warn before leaving
        window.addEventListener('beforeunload', e => {
            if (isDirty) {
                e.preventDefault();
                e.returnValue = '';
            }
        });
    }

    function setupMobileKeyboard() {
        const toolbar = document.querySelector('.zen-bottom-toolbar');
        if (!toolbar || !window.visualViewport) return;
        
        const updateToolbarPosition = () => {
            const viewport = window.visualViewport;
            const offsetBottom = window.innerHeight - viewport.height - viewport.offsetTop;
            toolbar.style.bottom = Math.max(0, offsetBottom) + 'px';
        };
        
        window.visualViewport.addEventListener('resize', updateToolbarPosition);
        window.visualViewport.addEventListener('scroll', updateToolbarPosition);
    }

    // Initialize
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
