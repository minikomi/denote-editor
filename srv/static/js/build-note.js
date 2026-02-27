// Build Note - Web research to build a note
(function() {
    const topicForm = document.getElementById('topic-form');
    const topicInput = document.getElementById('topic-input');
    const researchBtn = document.getElementById('research-btn');
    const researchOutput = document.getElementById('research-output');
    const outputTitle = document.getElementById('output-title');
    const outputContent = document.getElementById('output-content');
    const sourcesList = document.getElementById('sources-list');
    const expandBtn = document.getElementById('expand-btn');
    const followUpSection = document.getElementById('follow-up-section');
    const followUpForm = document.getElementById('follow-up-form');
    const followUpInput = document.getElementById('follow-up-input');
    const saveBtn = document.getElementById('save-btn');
    
    let currentTopic = '';
    let researchHistory = []; // Array of { query, content, sources }
    let isLoading = false;
    
    // Main topic research
    topicForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const topic = topicInput.value.trim();
        if (!topic || isLoading) return;
        
        currentTopic = topic;
        researchHistory = [];
        await doResearch(topic, true);
    });
    
    // Follow-up questions
    followUpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const query = followUpInput.value.trim();
        if (!query || isLoading) return;
        
        followUpInput.value = '';
        await doResearch(query, false);
    });
    
    // Expand research
    expandBtn.addEventListener('click', async () => {
        if (isLoading) return;
        await doResearch(`Tell me more details about ${currentTopic}`, false);
    });
    
    // Save as note
    saveBtn.addEventListener('click', async () => {
        if (researchHistory.length === 0) return;
        
        // Build org-mode content
        let orgContent = '';
        const allSources = [];
        
        for (const entry of researchHistory) {
            if (entry.query !== currentTopic) {
                orgContent += `\n** ${entry.query}\n\n`;
            }
            orgContent += convertToOrg(entry.content) + '\n';
            
            // Collect unique sources
            for (const src of entry.sources) {
                if (!allSources.find(s => s.url === src.url)) {
                    allSources.push(src);
                }
            }
        }
        
        // Add sources section
        if (allSources.length > 0) {
            orgContent += '\n** Sources\n\n';
            for (let i = 0; i < allSources.length; i++) {
                orgContent += `- [[${allSources[i].url}][${allSources[i].title}]]\n`;
            }
        }
        
        // Generate tags from topic
        const tags = currentTopic.toLowerCase()
            .replace(/[^a-z0-9\s]/g, '')
            .split(/\s+/)
            .filter(w => w.length > 2)
            .slice(0, 3);
        
        // Create note via API
        try {
            const resp = await fetch('/api/create-note', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: currentTopic,
                    tags: tags,
                    body: orgContent.trim()
                })
            });
            
            if (!resp.ok) throw new Error(await resp.text());
            
            const data = await resp.json();
            // Redirect to edit the new note
            window.location.href = `/note/${data.id}/edit`;
        } catch (err) {
            alert('Failed to save note: ' + err.message);
        }
    });
    
    async function doResearch(query, isNewTopic) {
        isLoading = true;
        researchBtn.disabled = true;
        expandBtn.disabled = true;
        
        // Show output section
        researchOutput.classList.remove('hidden');
        
        if (isNewTopic) {
            outputTitle.textContent = currentTopic;
            outputContent.innerHTML = `
                <div class="loading">
                    <div class="loading-spinner"></div>
                    <span>Researching...</span>
                </div>
            `;
            sourcesList.innerHTML = '';
        } else {
            // Add loading indicator for follow-up
            outputContent.innerHTML += `
                <div class="loading" id="loading-indicator">
                    <div class="loading-spinner"></div>
                    <span>Researching...</span>
                </div>
            `;
        }
        
        try {
            const resp = await fetch('/api/kagi-fastgpt', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query })
            });
            
            if (!resp.ok) throw new Error(await resp.text());
            
            const data = await resp.json();
            
            // Store in history
            researchHistory.push({
                query: query,
                content: data.output,
                sources: data.references || []
            });
            
            // Render all history
            renderHistory();
            
            // Show follow-up section
            followUpSection.classList.remove('hidden');
            
            // Enable save
            saveBtn.disabled = false;
            
        } catch (err) {
            const loadingEl = document.getElementById('loading-indicator');
            if (loadingEl) loadingEl.remove();
            
            outputContent.innerHTML += `<p style="color: #c00;">Error: ${escapeHtml(err.message)}</p>`;
        } finally {
            isLoading = false;
            researchBtn.disabled = false;
            expandBtn.disabled = false;
        }
    }
    
    function renderHistory() {
        let html = '';
        const allSources = [];
        
        for (let i = 0; i < researchHistory.length; i++) {
            const entry = researchHistory[i];
            const isFirst = i === 0;
            
            html += `<div class="research-entry">`;
            if (!isFirst) {
                html += `<div class="research-query">${escapeHtml(entry.query)}</div>`;
            }
            html += formatContent(entry.content);
            html += `</div>`;
            
            // Collect sources
            for (const src of entry.sources) {
                if (!allSources.find(s => s.url === src.url)) {
                    allSources.push(src);
                }
            }
        }
        
        outputContent.innerHTML = html;
        
        // Render sources
        if (allSources.length > 0) {
            let sourcesHtml = '<h3>Sources</h3>';
            for (let i = 0; i < allSources.length; i++) {
                const src = allSources[i];
                const domain = new URL(src.url).hostname.replace('www.', '');
                sourcesHtml += `
                    <div class="source-item">
                        <span class="source-num">${i + 1}</span>
                        <div class="source-info">
                            <a href="${escapeHtml(src.url)}" class="source-title" target="_blank">
                                ${escapeHtml(src.title)}
                            </a>
                            <div class="source-domain">${escapeHtml(domain)}</div>
                        </div>
                    </div>
                `;
            }
            sourcesList.innerHTML = sourcesHtml;
        }
    }
    
    function formatContent(text) {
        // Convert Kagi markdown-ish output to HTML
        let html = escapeHtml(text);
        
        // Bold **text**
        html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        
        // References 【1】【2】 - make smaller
        html = html.replace(/【(\d+)】/g, '<sup style="font-size:11px;color:#888;">[$1]</sup>');
        
        // Line breaks to paragraphs
        html = html.split(/\n\n+/).map(p => {
            p = p.trim();
            if (!p) return '';
            // Check if it's a list
            if (p.match(/^- /m)) {
                const items = p.split(/\n/).map(line => {
                    if (line.startsWith('- ')) {
                        return `<li>${line.slice(2)}</li>`;
                    }
                    return line;
                }).join('');
                return `<ul>${items}</ul>`;
            }
            return `<p>${p.replace(/\n/g, '<br>')}</p>`;
        }).join('');
        
        return html;
    }
    
    function convertToOrg(text) {
        // Convert Kagi output to org-mode
        let org = text;
        
        // Remove citation markers 【1】
        org = org.replace(/【\d+】/g, '');
        
        // Bold **text** -> *text*
        org = org.replace(/\*\*([^*]+)\*\*/g, '*$1*');
        
        return org;
    }
    
    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }
})();
