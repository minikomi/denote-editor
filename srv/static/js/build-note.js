// Build Note - Web research to build a single document
(function() {
    const topicForm = document.getElementById('topic-form');
    const topicInput = document.getElementById('topic-input');
    const startBtn = document.getElementById('start-btn');
    const workspace = document.getElementById('workspace');
    const statusEl = document.getElementById('status');
    const documentEl = document.getElementById('document');
    const sourcesEl = document.getElementById('sources');
    const refineForm = document.getElementById('refine-form');
    const refineInput = document.getElementById('refine-input');
    const refineBtn = document.getElementById('refine-btn');
    const saveBtn = document.getElementById('save-btn');

    let currentDocument = '';
    let currentSources = [];
    let currentTopic = '';

    // Start research
    topicForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const topic = topicInput.value.trim();
        if (!topic) return;

        currentTopic = topic;
        currentDocument = '';
        currentSources = [];
        
        workspace.classList.remove('hidden');
        setLoading(true);
        statusEl.textContent = 'Starting research...';
        documentEl.innerHTML = '';
        sourcesEl.innerHTML = '';

        await doResearch(topic);
    });

    // Refine/expand document
    refineForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const instruction = refineInput.value.trim();
        if (!instruction) return;

        refineInput.value = '';
        setLoading(true);
        statusEl.textContent = 'Researching...';

        await doResearch(instruction);
    });

    async function doResearch(query) {
        try {
            const response = await fetch('/api/build-note/agent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: currentDocument ? 'refine' : 'research',
                    query: query,
                    document: currentDocument,
                    sources: currentSources
                })
            });

            if (!response.ok) {
                throw new Error(await response.text());
            }

            // Handle SSE stream
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop(); // Keep incomplete line in buffer

                let currentEvent = '';
                for (const line of lines) {
                    if (line.startsWith('event: ')) {
                        currentEvent = line.slice(7);
                    } else if (line.startsWith('data: ')) {
                        const data = line.slice(6);
                        handleEvent(currentEvent, data);
                    }
                }
            }
        } catch (err) {
            statusEl.textContent = 'Error: ' + err.message;
            console.error(err);
        } finally {
            setLoading(false);
        }
    }

    function handleEvent(event, data) {
        switch (event) {
            case 'status':
                statusEl.textContent = data;
                break;
            case 'kagi':
                const kagi = JSON.parse(data);
                statusEl.textContent = `Found ${kagi.references?.length || 0} sources...`;
                break;
            case 'document':
                const doc = JSON.parse(data);
                currentDocument = doc.content;
                renderDocument(doc.content);
                
                // Merge sources
                if (doc.references) {
                    for (const ref of doc.references) {
                        if (!currentSources.find(s => s.url === ref.url)) {
                            currentSources.push({ title: ref.title, url: ref.url });
                        }
                    }
                    renderSources();
                }
                break;
            case 'error':
                statusEl.textContent = 'Error: ' + data;
                break;
            case 'done':
                statusEl.textContent = 'Ready';
                break;
        }
    }

    function renderDocument(content) {
        // Convert org-mode to simple HTML for preview
        // Process line by line to handle headings properly
        const lines = content.split('\n');
        let html = '';
        let inList = false;
        
        for (let line of lines) {
            // Headings (must be at start of line)
            if (line.match(/^\*\*\* /)) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h4>' + formatInline(line.slice(4)) + '</h4>';
            } else if (line.match(/^\*\* /)) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h3>' + formatInline(line.slice(3)) + '</h3>';
            } else if (line.match(/^\* /)) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h2>' + formatInline(line.slice(2)) + '</h2>';
            } else if (line.match(/^- /)) {
                if (!inList) { html += '<ul>'; inList = true; }
                html += '<li>' + formatInline(line.slice(2)) + '</li>';
            } else if (line.trim() === '') {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<br>';
            } else {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<p>' + formatInline(line) + '</p>';
            }
        }
        if (inList) html += '</ul>';
        
        documentEl.innerHTML = '<div class="doc-preview">' + html + '</div>';
    }
    
    function formatInline(text) {
        return text
            .replace(/\*([^*]+)\*/g, '<strong>$1</strong>')  // *bold*
            .replace(/\/([^\/]+)\//g, '<em>$1</em>')          // /italic/
            .replace(/=([^=]+)=/g, '<code>$1</code>')         // =code=
            .replace(/~([^~]+)~/g, '<code>$1</code>')         // ~verbatim~
            .replace(/\[\[(https?:\/\/[^\]]+)\]\[([^\]]+)\]\]/g, '<a href="$1" target="_blank">$2</a>') // [[url][text]]
            .replace(/\[(\d+)\]/g, '<sup class="citation">[$1]</sup>'); // [1] citations
    }

    function renderSources() {
        sourcesEl.innerHTML = currentSources.map((s, i) => 
            `<div class="source">
                <span class="source-num">[${i + 1}]</span>
                <a href="${s.url}" target="_blank">${s.title || s.url}</a>
            </div>`
        ).join('');
    }

    function setLoading(loading) {
        startBtn.disabled = loading;
        refineBtn.disabled = loading;
        saveBtn.disabled = loading || !currentDocument;
        if (loading) {
            workspace.classList.add('loading');
        } else {
            workspace.classList.remove('loading');
        }
    }

    // Save note
    saveBtn.addEventListener('click', async () => {
        if (!currentDocument) return;

        // Ask for title
        const title = prompt('Note title:', currentTopic);
        if (!title) return;

        // Ask for tags
        const tagsStr = prompt('Tags (comma-separated):', 'research');
        const tags = tagsStr ? tagsStr.split(',').map(t => t.trim()).filter(Boolean) : ['research'];

        setLoading(true);
        statusEl.textContent = 'Saving note...';

        try {
            const response = await fetch('/api/capture', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: title,
                    tags: tags,
                    body: currentDocument
                })
            });

            if (!response.ok) {
                throw new Error(await response.text());
            }

            const result = await response.json();
            statusEl.textContent = 'Saved!';
            
            // Navigate to the new note
            if (result.id) {
                window.location.href = '/note/' + result.id;
            }
        } catch (err) {
            statusEl.textContent = 'Save failed: ' + err.message;
        } finally {
            setLoading(false);
        }
    });
})();
