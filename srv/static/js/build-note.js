// Build Note - LLM-driven research to build a document
(function() {
    const topicForm = document.getElementById('topic-form');
    const topicInput = document.getElementById('topic-input');
    const startBtn = document.getElementById('start-btn');
    const workspace = document.getElementById('workspace');
    const stepsEl = document.getElementById('steps');
    const documentEl = document.getElementById('document');
    const sourcesContainer = document.getElementById('sources-container');
    const sourcesEl = document.getElementById('sources');
    const refineForm = document.getElementById('refine-form');
    const refineInput = document.getElementById('refine-input');
    const refineBtn = document.getElementById('refine-btn');
    const saveBtn = document.getElementById('save-btn');

    let currentDocument = '';
    let currentSources = [];
    let currentTopic = '';
    let stepCounter = 0;

    // Start research
    topicForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const topic = topicInput.value.trim();
        if (!topic) return;

        currentTopic = topic;
        currentDocument = '';
        currentSources = [];
        stepCounter = 0;
        
        workspace.classList.remove('hidden');
        stepsEl.innerHTML = '';
        documentEl.innerHTML = '';
        sourcesEl.innerHTML = '';
        sourcesContainer.classList.add('hidden');
        setLoading(true);

        await doResearch(topic);
    });

    // Refine/expand document
    refineForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const instruction = refineInput.value.trim();
        if (!instruction) return;

        refineInput.value = '';
        setLoading(true);

        await doResearch(instruction);
    });

    function addStep(type, title, detail = '') {
        stepCounter++;
        const stepId = 'step-' + stepCounter;
        const iconHTML = type === 'searching' 
            ? '<div class="spinner"></div>'
            : type === 'thinking'
            ? '<div class="spinner"></div>'
            : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg>';
        
        const stepHTML = `
            <div class="step" id="${stepId}">
                <div class="step-icon ${type}">${iconHTML}</div>
                <div class="step-content">
                    <div class="step-title">${title}</div>
                    <div class="step-detail">${detail}</div>
                    <div class="step-sources"></div>
                </div>
            </div>
        `;
        stepsEl.insertAdjacentHTML('beforeend', stepHTML);
        return stepId;
    }

    function updateStep(stepId, updates) {
        const step = document.getElementById(stepId);
        if (!step) return;
        
        if (updates.type) {
            const icon = step.querySelector('.step-icon');
            icon.className = 'step-icon ' + updates.type;
            if (updates.type === 'done') {
                icon.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg>';
            }
        }
        if (updates.detail !== undefined) {
            step.querySelector('.step-detail').textContent = updates.detail;
        }
        if (updates.sources) {
            const sourcesDiv = step.querySelector('.step-sources');
            sourcesDiv.innerHTML = updates.sources.map(s => 
                `<a href="${s.url}" target="_blank" class="step-source" title="${s.title}">${s.title || new URL(s.url).hostname}</a>`
            ).join('');
        }
    }

    async function doResearch(message) {
        let currentSearchStep = null;
        let thinkingStep = null;
        
        try {
            const response = await fetch('/api/build-note/agent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message: message,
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
                buffer = lines.pop();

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
            addStep('done', 'Error', err.message);
            console.error(err);
        } finally {
            setLoading(false);
        }
    }
    
    let thinkingStepId = null;
    let searchSteps = {};  // Map query -> stepId for parallel searches
    
    function handleEvent(event, data) {
        switch (event) {
            case 'thinking':
                thinkingStepId = addStep('thinking', 'Thinking', data);
                break;
            
            case 'plan':
                // Show what the LLM decided to do
                const planData = JSON.parse(data);
                if (thinkingStepId) {
                    const planContent = planData.content.trim();
                    if (planContent.startsWith('NO_SEARCH')) {
                        updateStep(thinkingStepId, { type: 'done', detail: 'Editing existing content' });
                    } else {
                        // Show the planned queries
                        const queries = planContent.split('\n').filter(q => q.trim());
                        updateStep(thinkingStepId, { 
                            type: 'done', 
                            detail: `Planning: ${queries.length} search${queries.length > 1 ? 'es' : ''}` 
                        });
                    }
                }
                thinkingStepId = null;
                break;
                
            case 'search':
                // All searches start at once (parallel)
                const searchData = JSON.parse(data);
                const stepId = addStep('searching', 'Searching', searchData.query);
                searchSteps[searchData.query] = stepId;
                break;
                
            case 'search_done':
                const searchResult = JSON.parse(data);
                const resultStepId = searchSteps[searchResult.query];
                if (resultStepId) {
                    updateStep(resultStepId, {
                        type: 'done',
                        detail: `Found ${searchResult.references?.length || 0} sources`,
                        sources: searchResult.references || []
                    });
                }
                // Add to accumulated sources
                if (searchResult.references) {
                    for (const ref of searchResult.references) {
                        if (!currentSources.find(s => s.url === ref.url)) {
                            currentSources.push({ title: ref.title, url: ref.url });
                        }
                    }
                }
                break;
                
            case 'document':
                const doc = JSON.parse(data);
                currentDocument = doc.content;
                renderDocument(doc.content);
                
                // Update thinking step if still active
                if (thinkingStepId) {
                    updateStep(thinkingStepId, { type: 'done', detail: 'Document updated' });
                    thinkingStepId = null;
                }
                
                // Merge any new references
                if (doc.references) {
                    for (const ref of doc.references) {
                        if (!currentSources.find(s => s.url === ref.url)) {
                            currentSources.push({ title: ref.title, url: ref.url });
                        }
                    }
                }
                renderSources();
                // Clear search steps for next round
                searchSteps = {};
                break;
                
            case 'error':
                addStep('done', 'Error', data);
                break;
                
            case 'done':
                // All done
                break;
        }
    }

    function renderDocument(content) {
        const lines = content.split('\n');
        let html = '';
        let inList = false;
        
        for (let line of lines) {
            let match;
            // Org-mode headings: *, **, ***
            if ((match = line.match(/^\*\*\*\s+(.+)$/))) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h4>' + formatInline(match[1]) + '</h4>';
            } else if ((match = line.match(/^\*\*\s+(.+)$/))) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h3>' + formatInline(match[1]) + '</h3>';
            } else if ((match = line.match(/^\*\s+(.+)$/))) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h2>' + formatInline(match[1]) + '</h2>';
            // Markdown headings: #, ##, ###
            } else if ((match = line.match(/^###\s+(.+)$/))) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h4>' + formatInline(match[1]) + '</h4>';
            } else if ((match = line.match(/^##\s+(.+)$/))) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h3>' + formatInline(match[1]) + '</h3>';
            } else if ((match = line.match(/^#\s+(.+)$/))) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<h2>' + formatInline(match[1]) + '</h2>';
            // Lists
            } else if (line.match(/^[-*]\s/)) {
                if (!inList) { html += '<ul>'; inList = true; }
                html += '<li>' + formatInline(line.slice(2)) + '</li>';
            // Horizontal rule
            } else if (line.match(/^---+$/)) {
                if (inList) { html += '</ul>'; inList = false; }
                html += '<hr>';
            // Empty line
            } else if (line.trim() === '') {
                if (inList) { html += '</ul>'; inList = false; }
            // Regular paragraph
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
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')  // **bold** (markdown)
            .replace(/\*([^*]+)\*/g, '<strong>$1</strong>')       // *bold* (org)
            .replace(/\/([^\/]+)\//g, '<em>$1</em>')              // /italic/ (org)
            .replace(/_([^_]+)_/g, '<em>$1</em>')                 // _italic_ (markdown)
            .replace(/=([^=]+)=/g, '<code>$1</code>')             // =code= (org)
            .replace(/~([^~]+)~/g, '<code>$1</code>')             // ~verbatim~ (org)
            .replace(/`([^`]+)`/g, '<code>$1</code>')             // `code` (markdown)
            .replace(/\[\[(https?:\/\/[^\]]+)\]\[([^\]]+)\]\]/g, '<a href="$1" target="_blank">$2</a>') // [[url][text]] (org)
            .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank">$1</a>')     // [text](url) (markdown)
            .replace(/\[(\d+)\]/g, '<sup class="citation">[$1]</sup>');  // [1] citations
    }

    function renderSources() {
        if (currentSources.length === 0) {
            sourcesContainer.classList.add('hidden');
            return;
        }
        sourcesContainer.classList.remove('hidden');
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
    }

    // Save note
    saveBtn.addEventListener('click', async () => {
        if (!currentDocument) return;

        const title = prompt('Note title:', currentTopic);
        if (!title) return;

        const tagsStr = prompt('Tags (comma-separated):', 'research');
        const tags = tagsStr ? tagsStr.split(',').map(t => t.trim()).filter(Boolean) : ['research'];

        setLoading(true);
        const saveStep = addStep('thinking', 'Saving note...', title);

        try {
            const response = await fetch('/quick-capture', {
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
            updateStep(saveStep, { type: 'done', detail: 'Saved!' });
            
            if (result.id) {
                window.location.href = '/note/' + result.id;
            }
        } catch (err) {
            updateStep(saveStep, { type: 'done', detail: 'Failed: ' + err.message });
        } finally {
            setLoading(false);
        }
    });
})();
