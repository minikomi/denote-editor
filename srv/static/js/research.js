// Research Agent JS
(function() {
    const messagesEl = document.getElementById('messages');
    const inputForm = document.getElementById('input-form');
    const inputEl = document.getElementById('input');
    const sendBtn = document.getElementById('send-btn');
    const clearBtn = document.getElementById('clear-btn');
    
    let conversationHistory = [];
    let isProcessing = false;
    
    // Auto-resize textarea
    inputEl.addEventListener('input', () => {
        inputEl.style.height = 'auto';
        inputEl.style.height = Math.min(inputEl.scrollHeight, 120) + 'px';
    });
    
    // Handle form submit
    inputForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const query = inputEl.value.trim();
        if (!query || isProcessing) return;
        
        // Add user message
        addMessage('user', query);
        conversationHistory.push({ role: 'user', content: query });
        
        // Clear input
        inputEl.value = '';
        inputEl.style.height = 'auto';
        
        // Process
        await processQuery();
    });
    
    // Clear conversation
    clearBtn.addEventListener('click', () => {
        conversationHistory = [];
        messagesEl.innerHTML = `
            <div class="message assistant">
                <div class="message-content">
                    <p>I can search through your notes to answer questions. What would you like to know?</p>
                </div>
            </div>
        `;
    });
    
    function addMessage(role, content) {
        const div = document.createElement('div');
        div.className = `message ${role}`;
        div.innerHTML = `<div class="message-content">${formatContent(content)}</div>`;
        messagesEl.appendChild(div);
        scrollToBottom();
        return div;
    }
    
    function addThinking() {
        const div = document.createElement('div');
        div.className = 'message assistant thinking-msg';
        div.innerHTML = `
            <div class="thinking">
                <div class="thinking-dots"><span></span><span></span><span></span></div>
                <span>Searching notes...</span>
            </div>
        `;
        messagesEl.appendChild(div);
        scrollToBottom();
        return div;
    }
    
    function removeThinking() {
        const el = messagesEl.querySelector('.thinking-msg');
        if (el) el.remove();
    }
    
    function addToolCall(name, args, result) {
        const div = document.createElement('div');
        div.className = 'tool-call';
        div.innerHTML = `
            <div class="tool-call-header" onclick="this.parentElement.classList.toggle('expanded')">
                <span class="tool-call-icon">🔍</span>
                <span class="tool-call-name">${escapeHtml(name)}</span>
                <span class="tool-call-toggle">▼</span>
            </div>
            <div class="tool-call-content">
                <div class="tool-call-args">${escapeHtml(JSON.stringify(args, null, 2))}</div>
                <div class="tool-call-result">${escapeHtml(result.substring(0, 2000))}${result.length > 2000 ? '...' : ''}</div>
            </div>
        `;
        return div;
    }
    
    function formatContent(content) {
        // Convert markdown-ish to HTML
        let html = escapeHtml(content);
        
        // Links to notes [[id]] or denote:id
        html = html.replace(/\[\[([0-9T]+)\]\]/g, '<a href="/note/$1" class="note-link">$1</a>');
        html = html.replace(/denote:([0-9T]+)/g, '<a href="/note/$1" class="note-link">$1</a>');
        
        // Bold **text**
        html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        
        // Code `text`
        html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
        
        // Code blocks
        html = html.replace(/```([\s\S]*?)```/g, '<pre><code>$1</code></pre>');
        
        // Line breaks to paragraphs
        html = html.split(/\n\n+/).map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
        
        return html;
    }
    
    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }
    
    function scrollToBottom() {
        messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    
    async function processQuery() {
        isProcessing = true;
        sendBtn.disabled = true;
        
        const thinkingEl = addThinking();
        
        try {
            const response = await fetch('/api/research', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ messages: conversationHistory })
            });
            
            if (!response.ok) {
                throw new Error(await response.text());
            }
            
            // Stream response
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            
            let assistantContent = '';
            let assistantEl = null;
            let buffer = '';
            
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                
                buffer += decoder.decode(value, { stream: true });
                
                // Process complete lines
                const lines = buffer.split('\n');
                buffer = lines.pop(); // Keep incomplete line in buffer
                
                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    const data = line.slice(6);
                    if (data === '[DONE]') continue;
                    
                    try {
                        const event = JSON.parse(data);
                        
                        if (event.type === 'tool_call') {
                            // Show tool being called
                            thinkingEl.querySelector('.thinking span').textContent = 
                                `Calling ${event.name}...`;
                        } else if (event.type === 'tool_result') {
                            // Add tool call display
                            removeThinking();
                            const toolEl = addToolCall(event.name, event.args, event.result);
                            messagesEl.appendChild(toolEl);
                            scrollToBottom();
                            // Re-add thinking for next step
                            messagesEl.appendChild(thinkingEl);
                            thinkingEl.querySelector('.thinking span').textContent = 'Thinking...';
                        } else if (event.type === 'text') {
                            removeThinking();
                            assistantContent += event.content;
                            if (!assistantEl) {
                                assistantEl = addMessage('assistant', assistantContent);
                            } else {
                                assistantEl.querySelector('.message-content').innerHTML = 
                                    formatContent(assistantContent);
                            }
                            scrollToBottom();
                        } else if (event.type === 'error') {
                            throw new Error(event.message);
                        }
                    } catch (e) {
                        if (e.message !== 'Unexpected end of JSON input') {
                            console.error('Parse error:', e, line);
                        }
                    }
                }
            }
            
            removeThinking();
            
            if (assistantContent) {
                conversationHistory.push({ role: 'assistant', content: assistantContent });
            }
            
        } catch (err) {
            removeThinking();
            addMessage('assistant', `Error: ${err.message}`);
        } finally {
            isProcessing = false;
            sendBtn.disabled = false;
            inputEl.focus();
        }
    }
})();
