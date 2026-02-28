(function() {
    'use strict';

    // State
    let currentDocument = '';
    let currentSources = [];
    let allNotes = [];
    let loading = false;

    // Elements
    const chat = document.getElementById('chat');
    const chatForm = document.getElementById('chat-form');
    const chatInput = document.getElementById('chat-input');
    const sendBtn = document.getElementById('send-btn');
    const saveBtn = document.getElementById('save-btn');
    const loadBtn = document.getElementById('load-btn');
    const docPanel = document.getElementById('doc-panel');
    const docToggle = document.getElementById('doc-toggle');
    const docContent = document.getElementById('doc-content');
    const sourcesPanel = document.getElementById('sources-panel');
    const sourcesEl = document.getElementById('sources');
    const noteModal = document.getElementById('note-modal');
    const noteSearch = document.getElementById('note-search');
    const noteList = document.getElementById('note-list');
    const modalClose = document.getElementById('modal-close');

    // Initialize
    init();

    function init() {
        chatForm.addEventListener('submit', handleSubmit);
        saveBtn.addEventListener('click', handleSave);
        loadBtn.addEventListener('click', openNoteModal);
        docToggle.addEventListener('click', toggleDoc);
        modalClose.addEventListener('click', closeNoteModal);
        noteSearch.addEventListener('input', filterNotes);
        noteModal.addEventListener('click', (e) => {
            if (e.target === noteModal) closeNoteModal();
        });

        // Load notes list for modal
        fetchNotes();
    }

    async function fetchNotes() {
        try {
            const res = await fetch('/api/notes');
            allNotes = await res.json();
        } catch (e) {
            console.error('Failed to fetch notes:', e);
        }
    }

    function openNoteModal() {
        noteModal.classList.remove('hidden');
        noteSearch.value = '';
        renderNoteList(allNotes.slice(0, 50));
        noteSearch.focus();
    }

    function closeNoteModal() {
        noteModal.classList.add('hidden');
    }

    function filterNotes() {
        const q = noteSearch.value.toLowerCase();
        const filtered = allNotes.filter(n => 
            n.title.toLowerCase().includes(q) ||
            (n.tags && n.tags.some(t => t.toLowerCase().includes(q)))
        ).slice(0, 50);
        renderNoteList(filtered);
    }

    function renderNoteList(notes) {
        noteList.innerHTML = notes.map(n => `
            <div class="note-item" data-id="${n.id}">
                <div class="note-title">${escapeHtml(n.title)}</div>
                <div class="note-tags">
                    ${(n.tags || []).map(t => `<span class="note-tag">${escapeHtml(t)}</span>`).join('')}
                </div>
            </div>
        `).join('');

        // Add click handlers
        noteList.querySelectorAll('.note-item').forEach(el => {
            el.addEventListener('click', () => loadNote(el.dataset.id));
        });
    }

    async function loadNote(id) {
        closeNoteModal();
        setLoading(true);

        try {
            const res = await fetch(`/api/note/${id}`);
            if (!res.ok) throw new Error('Failed to load note');
            const data = await res.json();

            // Set as current document
            currentDocument = data.body || '';
            currentSources = [];

            // Add system message
            addMessage('system', `Loaded: ${data.title}`);

            // Show document
            renderDocument(currentDocument);
            docPanel.classList.remove('hidden');
            sourcesPanel.classList.add('hidden');

            updateUI();
        } catch (e) {
            addMessage('system', 'Failed to load note: ' + e.message);
        } finally {
            setLoading(false);
        }
    }

    async function handleSubmit(e) {
        e.preventDefault();
        const query = chatInput.value.trim();
        if (!query || loading) return;

        // Add user message
        addMessage('user', query);
        chatInput.value = '';
        setLoading(true);

        // Create status message that we'll update
        const statusEl = addMessage('status', '<span class="spinner"></span>Thinking...');
        let searchChips = null;

        try {
            const res = await fetch('/api/build-note/agent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message: query,
                    document: currentDocument
                })
            });

            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let currentEvent = 'message';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop();

                for (const line of lines) {
                    if (line.startsWith('event: ')) {
                        currentEvent = line.slice(7).trim();
                    } else if (line.startsWith('data: ')) {
                        try {
                            const data = JSON.parse(line.slice(6));
                            data.type = currentEvent;
                            handleEvent(data, statusEl);
                        } catch (e) {
                            console.warn('Failed to parse SSE:', line);
                        }
                        currentEvent = 'message';
                    }
                }
            }
        } catch (e) {
            statusEl.innerHTML = 'Error: ' + e.message;
            statusEl.classList.remove('status');
            statusEl.classList.add('system');
        } finally {
            setLoading(false);
        }
    }

    function handleEvent(data, statusEl) {
        switch (data.type) {
            case 'status':
                statusEl.innerHTML = `<span class="spinner"></span>${escapeHtml(data.message)}`;
                break;

            case 'plan':
                statusEl.innerHTML = `<span class="spinner"></span>${escapeHtml(data.content)}`;
                break;

            case 'search':
                // Show search queries as chips
                if (!statusEl.querySelector('.search-chips')) {
                    statusEl.innerHTML = 'Searching...<div class="search-chips"></div>';
                }
                const chips = statusEl.querySelector('.search-chips');
                chips.innerHTML += `<span class="search-chip" data-query="${escapeHtml(data.query)}">${escapeHtml(data.query)}</span>`;
                break;

            case 'search_done':
                const chip = statusEl.querySelector(`.search-chip[data-query="${CSS.escape(data.query)}"]`);
                if (chip) chip.classList.add('done');
                break;

            case 'sources':
                currentSources = data.sources || [];
                break;

            case 'document':
                const doc = data.content;
                currentDocument = doc;
                renderDocument(doc);
                docPanel.classList.remove('hidden');

                // Update status to done
                statusEl.innerHTML = 'Document updated';
                statusEl.classList.remove('status');
                statusEl.classList.add('system');

                // Show sources if any
                if (currentSources.length > 0) {
                    renderSources(currentSources);
                    sourcesPanel.classList.remove('hidden');
                }

                updateUI();
                break;

            case 'error':
                statusEl.innerHTML = 'Error: ' + escapeHtml(data.message);
                statusEl.classList.remove('status');
                statusEl.classList.add('system');
                break;

            case 'done':
                // Final cleanup if needed
                break;
        }

        scrollToBottom();
    }

    function addMessage(type, content) {
        const msg = document.createElement('div');
        msg.className = `message ${type}`;
        msg.innerHTML = `<div class="message-content">${type === 'user' ? escapeHtml(content) : content}</div>`;
        chat.appendChild(msg);
        scrollToBottom();
        return msg.querySelector('.message-content');
    }

    function scrollToBottom() {
        chat.scrollTop = chat.scrollHeight;
    }

    function renderDocument(content) {
        // Pre-process: strip ALL malformed Gemini link garbage before any other processing
        // Pattern: "https:/url" target"blank">Text -> Text
        content = content.replace(/"https?:[^"]*"\s*target[^>]*>/gi, '');
        // Pattern: "blank">Text or "_blank">Text -> Text  
        content = content.replace(/"_?blank"?\s*>/gi, '');
        // Pattern: <a> or </a> tags
        content = content.replace(/<\/?a>/gi, '');
        
        const lines = content.split('\n');
        let html = '';
        let inList = false;

        for (let line of lines) {
            let match;

            // Org-mode headings: *, **, ***
            if (match = line.match(/^(\*{1,3})\s+(.+)$/)) {
                if (inList) { html += '</ul>'; inList = false; }
                const level = match[1].length;
                html += `<h${level + 1}>${formatInline(match[2])}</h${level + 1}>`;
            }
            // Markdown headings: #, ##, ###
            else if (match = line.match(/^(#{1,3})\s+(.+)$/)) {
                if (inList) { html += '</ul>'; inList = false; }
                const level = match[1].length;
                html += `<h${level + 1}>${formatInline(match[2])}</h${level + 1}>`;
            }
            // List items
            else if (match = line.match(/^[-*+]\s+(.+)$/)) {
                if (!inList) { html += '<ul>'; inList = true; }
                html += `<li>${formatInline(match[1])}</li>`;
            }
            // Numbered list
            else if (match = line.match(/^\d+\.\s+(.+)$/)) {
                if (!inList) { html += '<ul>'; inList = true; }
                html += `<li>${formatInline(match[1])}</li>`;
            }
            // Blank line
            else if (line.trim() === '') {
                if (inList) { html += '</ul>'; inList = false; }
            }
            // Regular paragraph
            else {
                if (inList) { html += '</ul>'; inList = false; }
                html += `<p>${formatInline(line)}</p>`;
            }
        }

        if (inList) html += '</ul>';
        
        // Final cleanup: remove malformed link garbage from Gemini
        // Gemini outputs patterns like: "blank">Text or "_blank">Text
        html = html.replace(/"https?:[^"]*"\s*target[^>]*>/gi, '');
        html = html.replace(/"_?blank"?\s*>/gi, '');
        // Remove stray <a> and </a> tags  
        html = html.replace(/<\/?a>/gi, '');
        
        docContent.innerHTML = `<div class="doc-preview">${html}</div>`;
    }

    function formatInline(text) {
        // Clean up malformed link garbage that Gemini outputs
        // Pattern: "https:/url" target"blank">Text<a> -> just keep the text
        text = text.replace(/"https?:[^"]*"\s*target[^>]*>([^<]+)<\/?a?>/gi, '$1');
        // Standard HTML links: <a href="url">text</a> -> keep as link
        text = text.replace(/<a\s+href="([^"]+)"[^>]*>([^<]+)<\/a>/gi, '<a href="$1" target="_blank">$2</a>');
        
        // Process org-mode links: [[url][text]]
        text = text.replace(/\[\[([^\]]+)\]\[([^\]]+)\]\]/g, '<a href="$1" target="_blank">$2</a>');
        // Simple org links: [[url]]
        text = text.replace(/\[\[([^\]]+)\]\]/g, '<a href="$1" target="_blank">$1</a>');
        // Markdown links: [text](url)
        text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');
        // Bold: **text** or *text*
        text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        text = text.replace(/\*([^*]+)\*/g, '<strong>$1</strong>');
        // Italic: _text_ only (not /text/ as it breaks URLs)
        text = text.replace(/_([^_]+)_/g, '<em>$1</em>');
        // Code: =text= or `text`
        text = text.replace(/=([^=]+)=/g, '<code>$1</code>');
        text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
        return text;
    }

    function renderSources(sources) {
        sourcesEl.innerHTML = sources.map(s => `
            <div class="source-item">
                <a href="${escapeHtml(s.url)}" target="_blank">${escapeHtml(s.title)}</a>
                ${s.snippet ? `<div class="source-snippet">${escapeHtml(s.snippet.substring(0, 100))}...</div>` : ''}
            </div>
        `).join('');
    }

    function toggleDoc() {
        docPanel.classList.toggle('collapsed');
    }

    async function handleSave() {
        if (!currentDocument || loading) return;

        // Extract title from first heading or first line
        let title = 'Research Note';
        const lines = currentDocument.split('\n');
        for (const line of lines) {
            const match = line.match(/^[*#]+\s+(.+)$/) || line.match(/^(.+)$/);
            if (match && match[1].trim()) {
                title = match[1].trim();
                break;
            }
        }

        setLoading(true);
        try {
            const res = await fetch('/quick-capture', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: title,
                    tags: 'research',
                    body: currentDocument
                })
            });

            if (!res.ok) throw new Error('Save failed');
            const data = await res.json();

            addMessage('system', `Saved as: ${data.filename || title}`);
        } catch (e) {
            addMessage('system', 'Failed to save: ' + e.message);
        } finally {
            setLoading(false);
        }
    }

    function setLoading(state) {
        loading = state;
        sendBtn.disabled = state;
        chatInput.disabled = state;
        updateUI();
    }

    function updateUI() {
        saveBtn.disabled = loading || !currentDocument;
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
})();
