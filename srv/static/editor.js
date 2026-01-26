// Block-based Org Editor
class OrgEditor {
    constructor(container, initialContent = '') {
        this.container = container;
        this.blocks = [];
        this.activeBlockIndex = 0;
        this.slashMenuVisible = false;
        
        this.blockTypes = {
            paragraph: { icon: '¶', label: 'Text', prefix: '' },
            h1: { icon: 'H1', label: 'Heading 1', prefix: '* ' },
            h2: { icon: 'H2', label: 'Heading 2', prefix: '** ' },
            h3: { icon: 'H3', label: 'Heading 3', prefix: '*** ' },
            bullet: { icon: '•', label: 'Bullet List', prefix: '- ' },
            numbered: { icon: '1.', label: 'Numbered List', prefix: '1. ' },
            checkbox: { icon: '☐', label: 'Checkbox', prefix: '- [ ] ' },
            code: { icon: '</>', label: 'Code Block', prefix: '#+begin_src\n', suffix: '\n#+end_src' },
            quote: { icon: '❝', label: 'Quote', prefix: '#+begin_quote\n', suffix: '\n#+end_quote' },
        };
        
        this.init(initialContent);
    }
    
    init(content) {
        this.container.innerHTML = '';
        this.container.className = 'org-editor';
        
        // Create editor area
        this.editorEl = document.createElement('div');
        this.editorEl.className = 'editor-blocks';
        this.container.appendChild(this.editorEl);
        
        // Create slash menu
        this.slashMenu = document.createElement('div');
        this.slashMenu.className = 'slash-menu hidden';
        this.slashMenu.innerHTML = this.renderSlashMenu();
        this.container.appendChild(this.slashMenu);
        
        // Parse initial content
        this.blocks = this.parseOrgContent(content);
        if (this.blocks.length === 0) {
            this.blocks.push({ type: 'paragraph', content: '' });
        }
        
        this.render();
        this.bindEvents();
    }
    
    parseOrgContent(content) {
        if (!content || !content.trim()) return [];
        
        const lines = content.split('\n');
        const blocks = [];
        let i = 0;
        
        while (i < lines.length) {
            const line = lines[i];
            
            // Code block
            if (/^#\+begin_src/i.test(line.trim())) {
                let codeContent = [];
                i++;
                while (i < lines.length && !/^#\+end_src/i.test(lines[i].trim())) {
                    codeContent.push(lines[i]);
                    i++;
                }
                blocks.push({ type: 'code', content: codeContent.join('\n') });
                i++;
                continue;
            }
            
            // Quote block
            if (/^#\+begin_quote/i.test(line.trim())) {
                let quoteContent = [];
                i++;
                while (i < lines.length && !/^#\+end_quote/i.test(lines[i].trim())) {
                    quoteContent.push(lines[i]);
                    i++;
                }
                blocks.push({ type: 'quote', content: quoteContent.join('\n') });
                i++;
                continue;
            }
            
            // Skip directives
            if (line.trim().startsWith('#+')) {
                i++;
                continue;
            }
            
            // Headings
            const headingMatch = line.match(/^(\*{1,3})\s+(.*)$/);
            if (headingMatch) {
                const level = headingMatch[1].length;
                blocks.push({ type: `h${level}`, content: headingMatch[2] });
                i++;
                continue;
            }
            
            // Checkbox
            const checkboxMatch = line.match(/^\s*-\s*\[([ xX])\]\s*(.*)$/);
            if (checkboxMatch) {
                blocks.push({ 
                    type: 'checkbox', 
                    content: checkboxMatch[2],
                    checked: checkboxMatch[1] !== ' '
                });
                i++;
                continue;
            }
            
            // Bullet list
            const bulletMatch = line.match(/^\s*[-+]\s+(.*)$/);
            if (bulletMatch) {
                blocks.push({ type: 'bullet', content: bulletMatch[1] });
                i++;
                continue;
            }
            
            // Numbered list
            const numberedMatch = line.match(/^\s*\d+\.\s+(.*)$/);
            if (numberedMatch) {
                blocks.push({ type: 'numbered', content: numberedMatch[1] });
                i++;
                continue;
            }
            
            // Empty line - skip
            if (!line.trim()) {
                i++;
                continue;
            }
            
            // Paragraph
            blocks.push({ type: 'paragraph', content: line });
            i++;
        }
        
        return blocks;
    }
    
    toOrgContent() {
        let result = [];
        let numberedCounter = 1;
        let lastType = null;
        
        for (const block of this.blocks) {
            // Reset numbered counter when switching away from numbered
            if (block.type !== 'numbered' && lastType === 'numbered') {
                numberedCounter = 1;
            }
            
            switch (block.type) {
                case 'h1':
                    result.push(`* ${block.content}`);
                    break;
                case 'h2':
                    result.push(`** ${block.content}`);
                    break;
                case 'h3':
                    result.push(`*** ${block.content}`);
                    break;
                case 'bullet':
                    result.push(`- ${block.content}`);
                    break;
                case 'numbered':
                    result.push(`${numberedCounter}. ${block.content}`);
                    numberedCounter++;
                    break;
                case 'checkbox':
                    result.push(`- [${block.checked ? 'x' : ' '}] ${block.content}`);
                    break;
                case 'code':
                    result.push(`#+begin_src`);
                    result.push(block.content);
                    result.push(`#+end_src`);
                    break;
                case 'quote':
                    result.push(`#+begin_quote`);
                    result.push(block.content);
                    result.push(`#+end_quote`);
                    break;
                default:
                    if (block.content.trim()) {
                        result.push(block.content);
                    }
            }
            
            lastType = block.type;
        }
        
        return result.join('\n');
    }
    
    render() {
        this.editorEl.innerHTML = '';
        
        this.blocks.forEach((block, index) => {
            const blockEl = this.createBlockElement(block, index);
            this.editorEl.appendChild(blockEl);
        });
        
        // Add "add block" button at the end
        const addBtn = document.createElement('div');
        addBtn.className = 'add-block-btn';
        addBtn.innerHTML = '<span>+</span> Add block';
        addBtn.onclick = () => this.addBlockAfter(this.blocks.length - 1);
        this.editorEl.appendChild(addBtn);
    }
    
    createBlockElement(block, index) {
        const wrapper = document.createElement('div');
        wrapper.className = `block block-${block.type}`;
        wrapper.dataset.index = index;
        
        // Drag handle
        const handle = document.createElement('div');
        handle.className = 'block-handle';
        handle.innerHTML = '⋮⋮';
        handle.draggable = true;
        wrapper.appendChild(handle);
        
        // Block type indicator / menu trigger
        const typeBtn = document.createElement('button');
        typeBtn.className = 'block-type-btn';
        typeBtn.innerHTML = this.getBlockIcon(block.type);
        typeBtn.title = 'Change block type';
        typeBtn.onclick = (e) => this.showBlockTypeMenu(e, index);
        wrapper.appendChild(typeBtn);
        
        // Content area
        const content = document.createElement('div');
        content.className = 'block-content';
        
        if (block.type === 'checkbox') {
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = block.checked || false;
            checkbox.className = 'block-checkbox';
            checkbox.onchange = () => {
                this.blocks[index].checked = checkbox.checked;
            };
            content.appendChild(checkbox);
        }
        
        if (block.type === 'code') {
            const pre = document.createElement('pre');
            const code = document.createElement('code');
            code.contentEditable = true;
            code.textContent = block.content;
            code.className = 'block-code-content';
            this.bindContentEvents(code, index);
            pre.appendChild(code);
            content.appendChild(pre);
        } else {
            const editable = document.createElement('div');
            editable.contentEditable = true;
            editable.className = 'block-editable';
            if (block.content) {
                editable.textContent = block.content;
            } else {
                editable.classList.add('is-empty');
            }
            editable.dataset.placeholder = this.getPlaceholder(block.type);
            this.bindContentEvents(editable, index);
            content.appendChild(editable);
        }
        
        wrapper.appendChild(content);
        
        // Delete button
        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'block-delete';
        deleteBtn.innerHTML = '×';
        deleteBtn.title = 'Delete block';
        deleteBtn.onclick = () => this.deleteBlock(index);
        wrapper.appendChild(deleteBtn);
        
        return wrapper;
    }
    
    getBlockIcon(type) {
        const icons = {
            paragraph: '¶',
            h1: '<b>H1</b>',
            h2: '<b>H2</b>',
            h3: '<b>H3</b>',
            bullet: '•',
            numbered: '1.',
            checkbox: '☑',
            code: '&lt;/&gt;',
            quote: '❝',
        };
        return icons[type] || '¶';
    }
    
    getPlaceholder(type) {
        const placeholders = {
            paragraph: "Type '/' for commands...",
            h1: 'Heading 1',
            h2: 'Heading 2',
            h3: 'Heading 3',
            bullet: 'List item',
            numbered: 'List item',
            checkbox: 'To-do item',
            quote: 'Quote',
        };
        return placeholders[type] || '';
    }
    
    bindContentEvents(el, index) {
        el.addEventListener('input', () => {
            this.blocks[index].content = el.textContent;
            // Toggle empty class for placeholder
            if (el.textContent === '') {
                el.classList.add('is-empty');
            } else {
                el.classList.remove('is-empty');
            }
            this.hideSlashMenu();
        });
        
        el.addEventListener('keydown', (e) => this.handleKeyDown(e, index));
        
        el.addEventListener('focus', () => {
            this.activeBlockIndex = index;
        });
        
        el.addEventListener('paste', (e) => {
            e.preventDefault();
            const text = e.clipboardData.getData('text/plain');
            document.execCommand('insertText', false, text);
        });
    }
    
    handleKeyDown(e, index) {
        const el = e.target;
        const content = el.textContent;
        
        // Slash command - show menu when typing / on empty block
        if (e.key === '/' && content.trim() === '') {
            // Don't prevent default, let / be typed, then show menu
            setTimeout(() => {
                if (el.textContent === '/') {
                    el.textContent = '';
                    el.classList.add('is-empty');
                    this.blocks[index].content = '';
                    this.showSlashMenu(el, index);
                }
            }, 0);
            return;
        }
        
        // Enter - create new block
        if (e.key === 'Enter' && !e.shiftKey) {
            // In code blocks, allow normal enter
            if (this.blocks[index].type === 'code') {
                return;
            }
            
            e.preventDefault();
            
            // Get cursor position and split content
            const selection = window.getSelection();
            const range = selection.getRangeAt(0);
            const beforeCursor = content.substring(0, range.startOffset);
            const afterCursor = content.substring(range.startOffset);
            
            // Update current block
            this.blocks[index].content = beforeCursor;
            
            // Determine new block type (continue lists)
            let newType = 'paragraph';
            const currentType = this.blocks[index].type;
            if (['bullet', 'numbered', 'checkbox'].includes(currentType)) {
                if (beforeCursor.trim() === '') {
                    // Empty list item - convert to paragraph
                    this.blocks[index].type = 'paragraph';
                    this.render();
                    this.focusBlock(index);
                    return;
                }
                newType = currentType;
            }
            
            // Create new block
            const newBlock = { 
                type: newType, 
                content: afterCursor,
                checked: newType === 'checkbox' ? false : undefined
            };
            this.blocks.splice(index + 1, 0, newBlock);
            
            this.render();
            this.focusBlock(index + 1);
            return;
        }
        
        // Backspace at start - merge with previous or change type
        if (e.key === 'Backspace') {
            const selection = window.getSelection();
            if (selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                if (range.startOffset === 0 && range.endOffset === 0) {
                    e.preventDefault();
                    
                    // If not paragraph, convert to paragraph first
                    if (this.blocks[index].type !== 'paragraph') {
                        this.blocks[index].type = 'paragraph';
                        this.render();
                        this.focusBlock(index);
                        return;
                    }
                    
                    // Merge with previous block
                    if (index > 0) {
                        const prevContent = this.blocks[index - 1].content;
                        const curContent = this.blocks[index].content;
                        this.blocks[index - 1].content = prevContent + curContent;
                        this.blocks.splice(index, 1);
                        this.render();
                        this.focusBlock(index - 1, prevContent.length);
                    }
                    return;
                }
            }
        }
        
        // Arrow up at start - go to previous block
        if (e.key === 'ArrowUp') {
            const selection = window.getSelection();
            if (selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                if (range.startOffset === 0 && index > 0) {
                    e.preventDefault();
                    this.focusBlock(index - 1, -1);
                }
            }
        }
        
        // Arrow down at end - go to next block
        if (e.key === 'ArrowDown') {
            const selection = window.getSelection();
            if (selection.rangeCount > 0) {
                const range = selection.getRangeAt(0);
                if (range.endOffset === content.length && index < this.blocks.length - 1) {
                    e.preventDefault();
                    this.focusBlock(index + 1, 0);
                }
            }
        }
        
        // Tab - indent (for lists)
        if (e.key === 'Tab') {
            e.preventDefault();
            // Could implement indentation here
        }
        
        // Escape - hide slash menu
        if (e.key === 'Escape') {
            this.hideSlashMenu();
        }
    }
    
    showSlashMenu(el, index) {
        const rect = el.getBoundingClientRect();
        const containerRect = this.container.getBoundingClientRect();
        
        this.slashMenu.style.top = (rect.bottom - containerRect.top + 4) + 'px';
        this.slashMenu.style.left = (rect.left - containerRect.left) + 'px';
        this.slashMenu.classList.remove('hidden');
        this.slashMenuVisible = true;
        this.slashMenuIndex = index;
        
        // Focus first item
        const firstItem = this.slashMenu.querySelector('.slash-menu-item');
        if (firstItem) firstItem.focus();
    }
    
    hideSlashMenu() {
        this.slashMenu.classList.add('hidden');
        this.slashMenuVisible = false;
    }
    
    showBlockTypeMenu(e, index) {
        e.stopPropagation();
        const btn = e.target.closest('.block-type-btn');
        const rect = btn.getBoundingClientRect();
        const containerRect = this.container.getBoundingClientRect();
        
        this.slashMenu.style.top = (rect.bottom - containerRect.top + 4) + 'px';
        this.slashMenu.style.left = (rect.left - containerRect.left) + 'px';
        this.slashMenu.classList.remove('hidden');
        this.slashMenuVisible = true;
        this.slashMenuIndex = index;
    }
    
    renderSlashMenu() {
        let html = '<div class="slash-menu-inner">';
        html += '<div class="slash-menu-title">Turn into</div>';
        
        for (const [type, info] of Object.entries(this.blockTypes)) {
            html += `<button class="slash-menu-item" data-type="${type}">
                <span class="slash-menu-icon">${info.icon}</span>
                <span class="slash-menu-label">${info.label}</span>
            </button>`;
        }
        
        html += '</div>';
        return html;
    }
    
    bindEvents() {
        // Slash menu item clicks
        this.slashMenu.addEventListener('click', (e) => {
            const item = e.target.closest('.slash-menu-item');
            if (item) {
                const type = item.dataset.type;
                this.changeBlockType(this.slashMenuIndex, type);
                this.hideSlashMenu();
            }
        });
        
        // Click outside to close slash menu
        document.addEventListener('click', (e) => {
            if (this.slashMenuVisible && !this.slashMenu.contains(e.target)) {
                this.hideSlashMenu();
            }
        });
        
        // Keyboard navigation in slash menu
        this.slashMenu.addEventListener('keydown', (e) => {
            const items = Array.from(this.slashMenu.querySelectorAll('.slash-menu-item'));
            const currentIndex = items.indexOf(document.activeElement);
            
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                const next = items[currentIndex + 1] || items[0];
                next.focus();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                const prev = items[currentIndex - 1] || items[items.length - 1];
                prev.focus();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                document.activeElement.click();
            } else if (e.key === 'Escape') {
                this.hideSlashMenu();
                this.focusBlock(this.slashMenuIndex);
            }
        });
        
        // Drag and drop
        this.editorEl.addEventListener('dragstart', (e) => {
            const block = e.target.closest('.block');
            if (block) {
                e.dataTransfer.setData('text/plain', block.dataset.index);
                block.classList.add('dragging');
            }
        });
        
        this.editorEl.addEventListener('dragend', (e) => {
            const block = e.target.closest('.block');
            if (block) block.classList.remove('dragging');
        });
        
        this.editorEl.addEventListener('dragover', (e) => {
            e.preventDefault();
            const block = e.target.closest('.block');
            if (block && !block.classList.contains('dragging')) {
                const rect = block.getBoundingClientRect();
                const midY = rect.top + rect.height / 2;
                if (e.clientY < midY) {
                    block.classList.add('drag-over-top');
                    block.classList.remove('drag-over-bottom');
                } else {
                    block.classList.add('drag-over-bottom');
                    block.classList.remove('drag-over-top');
                }
            }
        });
        
        this.editorEl.addEventListener('dragleave', (e) => {
            const block = e.target.closest('.block');
            if (block) {
                block.classList.remove('drag-over-top', 'drag-over-bottom');
            }
        });
        
        this.editorEl.addEventListener('drop', (e) => {
            e.preventDefault();
            const fromIndex = parseInt(e.dataTransfer.getData('text/plain'));
            const toBlock = e.target.closest('.block');
            
            if (toBlock) {
                toBlock.classList.remove('drag-over-top', 'drag-over-bottom');
                let toIndex = parseInt(toBlock.dataset.index);
                
                const rect = toBlock.getBoundingClientRect();
                if (e.clientY > rect.top + rect.height / 2) {
                    toIndex++;
                }
                
                if (fromIndex !== toIndex) {
                    this.moveBlock(fromIndex, toIndex);
                }
            }
        });
    }
    
    changeBlockType(index, newType) {
        this.blocks[index].type = newType;
        if (newType === 'checkbox') {
            this.blocks[index].checked = false;
        }
        this.render();
        this.focusBlock(index);
    }
    
    addBlockAfter(index) {
        const newBlock = { type: 'paragraph', content: '' };
        this.blocks.splice(index + 1, 0, newBlock);
        this.render();
        this.focusBlock(index + 1);
    }
    
    deleteBlock(index) {
        if (this.blocks.length <= 1) {
            this.blocks[0] = { type: 'paragraph', content: '' };
        } else {
            this.blocks.splice(index, 1);
        }
        this.render();
        this.focusBlock(Math.max(0, index - 1));
    }
    
    moveBlock(fromIndex, toIndex) {
        const block = this.blocks.splice(fromIndex, 1)[0];
        if (toIndex > fromIndex) toIndex--;
        this.blocks.splice(toIndex, 0, block);
        this.render();
    }
    
    focusBlock(index, cursorPos = 0) {
        setTimeout(() => {
            const block = this.editorEl.querySelector(`[data-index="${index}"]`);
            if (block) {
                const editable = block.querySelector('[contenteditable]');
                if (editable) {
                    editable.focus();
                    
                    // Set cursor position
                    const range = document.createRange();
                    const sel = window.getSelection();
                    
                    if (editable.childNodes.length > 0) {
                        const textNode = editable.childNodes[0];
                        if (textNode.nodeType === Node.TEXT_NODE) {
                            const pos = cursorPos === -1 ? textNode.length : Math.min(cursorPos, textNode.length);
                            range.setStart(textNode, pos);
                            range.collapse(true);
                            sel.removeAllRanges();
                            sel.addRange(range);
                        }
                    }
                }
            }
        }, 0);
    }
    
    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
}

// Export for use
window.OrgEditor = OrgEditor;
