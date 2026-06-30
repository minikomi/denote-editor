// View page functionality - API-dependent features
// Requires view-shared.js to be loaded first

(function() {
    const viewBody = document.querySelector('.zen-view-body');
    if (!viewBody) return;

    // ===================
    // TODO/Checkbox Toggle
    // ===================
    
    viewBody.addEventListener('click', async (e) => {
        const toggle = e.target.closest('.org-checkbox, .org-todo, .org-done, .org-waiting, .org-next');
        if (!toggle || !toggle.dataset.line) return;
        
        e.preventDefault();
        e.stopPropagation();
        
        const noteId = toggle.dataset.note;
        const line = parseInt(toggle.dataset.line, 10);
        const isCheckbox = toggle.classList.contains('org-checkbox');
        
        // Visual feedback
        toggle.style.opacity = '0.5';
        
        try {
            const resp = await fetch(`/api/note/${noteId}/toggle-todo`, {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({line, checkbox: isCheckbox})
            });
            
            if (!resp.ok) throw new Error('Toggle failed');
            
            const result = await resp.json();
            
            // Update UI
            if (isCheckbox) {
                const li = toggle.closest('.org-checkbox-item');
                if (result.state === 'checked') {
                    toggle.textContent = '☑';
                    toggle.classList.add('org-checkbox-checked');
                    if (li) li.classList.add('org-checkbox-item-done');
                } else {
                    toggle.textContent = '☐';
                    toggle.classList.remove('org-checkbox-checked');
                    if (li) li.classList.remove('org-checkbox-item-done');
                }
            } else {
                toggle.textContent = result.state;
                toggle.className = toggle.className.replace(/org-(todo|done|waiting|next)/g, '');
                toggle.classList.add('org-' + result.state.toLowerCase());
                
                const fold = toggle.closest('.org-fold');
                if (fold) {
                    if (result.state === 'DONE' || result.state === 'CANCELLED') {
                        fold.classList.add('org-fold-done');
                    } else {
                        fold.classList.remove('org-fold-done');
                    }
                }
            }
        } catch (err) {
            console.error('Toggle error:', err);
        } finally {
            toggle.style.opacity = '';
        }
    });

    // ===================
    // Load Embedded Maps
    // ===================
    
    document.querySelectorAll('.maps-embed[data-maps-url]').forEach(async (embed) => {
        const mapsUrl = embed.dataset.mapsUrl;
        const container = embed.querySelector('.maps-iframe-container');
        
        try {
            const resp = await fetch('/api/maps-embed?url=' + encodeURIComponent(mapsUrl));
            if (!resp.ok) throw new Error('Failed to resolve map URL');
            const data = await resp.json();
            
            const iframe = document.createElement('iframe');
            iframe.src = data.embedUrl;
            iframe.loading = 'lazy';
            iframe.referrerPolicy = 'no-referrer-when-downgrade';
            iframe.allowFullscreen = true;
            
            container.innerHTML = '';
            container.appendChild(iframe);
        } catch (err) {
            console.error('Failed to load map:', err);
            container.innerHTML = '<div class="maps-loading">Failed to load map</div>';
        }
    });
})();

    // ===================
    // Active Timestamp Handling
    // ===================
    
    // Long-press on active timestamps opens edit modal
    let tsHoldTimer = null;
    let tsHoldEl = null;
    let tsHoldStarted = false;
    
    viewBody.addEventListener('pointerdown', (e) => {
        const ts = e.target.closest('.org-active-timestamp');
        if (!ts) {
            tsHoldStarted = false;
            return;
        }
        tsHoldStarted = true;
        tsHoldEl = ts;
        tsHoldTimer = setTimeout(() => {
            if (!tsHoldStarted) return;
            tsHoldStarted = false;
            openTsEditModal(ts);
        }, 500);
    });
    
    viewBody.addEventListener('pointermove', (e) => {
        if (tsHoldStarted) {
            const ts = e.target.closest('.org-active-timestamp');
            if (!ts || ts !== tsHoldEl) {
                tsHoldStarted = false;
                if (tsHoldTimer) clearTimeout(tsHoldTimer);
            }
        }
    });
    
    viewBody.addEventListener('pointerup', () => {
        tsHoldStarted = false;
        if (tsHoldTimer) {
            clearTimeout(tsHoldTimer);
            tsHoldTimer = null;
        }
    });
    
    viewBody.addEventListener('pointercancel', () => {
        tsHoldStarted = false;
        if (tsHoldTimer) {
            clearTimeout(tsHoldTimer);
            tsHoldTimer = null;
        }
    });
    
    function openTsEditModal(tsEl) {
        const tsData = tsEl.dataset.timestamp;
        if (!tsData) return;
        
        // Parse timestamp: "2026-06-25 Thu 14:26" or "2026-06-25 Thu"
        const parts = tsData.split(' ');
        const dateStr = parts[0];
        const timeStr = parts.length >= 3 ? parts[2] : '';
        
        // Get line number from closest parent with data-line
        const lineEl = tsEl.closest('[data-line]');
        const lineNum = lineEl ? lineEl.dataset.line : null;
        
        // Create modal using same classes as properties modal
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay open';
        overlay.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <span class="modal-title">Edit Timestamp</span>
                    <button type="button" class="modal-close" id="ts-edit-cancel">✕</button>
                </div>
                <div class="modal-body">
                    <label class="modal-label">
                        Date
                        <input type="date" class="modal-input" id="ts-edit-date" value="${dateStr}">
                    </label>
                    <label class="modal-label">
                        Time
                        <input type="time" class="modal-input" id="ts-edit-time" value="${timeStr}" ${timeStr ? '' : 'placeholder="--:--"'} step="60">
                    </label>
                </div>
                <div class="modal-footer">
                    <button type="button" class="modal-btn modal-btn-secondary" id="ts-edit-delete">Remove</button>
                    <div class="modal-footer-spacer"></div>
                    <button type="button" class="modal-btn modal-btn-primary" id="ts-edit-save">Save</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        
        document.getElementById('ts-edit-cancel').addEventListener('click', () => overlay.remove());
        document.getElementById('ts-edit-delete').addEventListener('click', async () => {
            if (!lineNum) { overlay.remove(); return; }
            // Delete timestamp - replace date/time with empty to remove
            const noteId = document.querySelector('.zen-view').dataset.noteId;
            if (!noteId) { overlay.remove(); return; }
            
            try {
                const resp = await fetch('/api/note/' + noteId + '/edit-timestamp', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({line: lineNum, timestamp: ''})
                });
                if (resp.ok) {
                    // Remove the timestamp element from DOM
                    tsEl.remove();
                    overlay.remove();
                }
            } catch (err) {
                console.error('Failed to remove timestamp:', err);
            }
            overlay.remove();
        });
        
        document.getElementById('ts-edit-save').addEventListener('click', async () => {
            const dateInput = document.getElementById('ts-edit-date');
            const timeInput = document.getElementById('ts-edit-time');
            if (!dateInput.value) { overlay.remove(); return; }
            
            const noteId = document.querySelector('.zen-view').dataset.noteId;
            if (!noteId) { overlay.remove(); return; }
            
            // Build timestamp
            const dateVal = dateInput.value; // YYYY-MM-DD
            const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            const d = new Date(dateVal + 'T12:00:00');
            const dayName = dayNames[d.getDay()];
            let newTs = dateVal + ' ' + dayName;
            if (timeInput.value) {
                newTs += ' ' + timeInput.value;
            }
            
            try {
                const resp = await fetch('/api/note/' + noteId + '/edit-timestamp', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({line: parseInt(lineNum, 10), timestamp: newTs})
                });
                if (resp.ok) {
                    // Update the DOM
                    tsEl.dataset.timestamp = newTs;
                    const dateSpan = tsEl.querySelector('.org-ts-date');
                    const daySpan = tsEl.querySelector('.org-ts-day');
                    const timeSpan = tsEl.querySelector('.org-ts-time');
                    const tsParts = newTs.split(' ');
                    if (dateSpan && tsParts[0]) dateSpan.textContent = tsParts[0];
                    if (daySpan && tsParts[1]) daySpan.textContent = tsParts[1];
                    if (timeSpan) {
                        if (tsParts[2]) {
                            timeSpan.textContent = tsParts[2];
                            timeSpan.style.display = '';
                        } else {
                            timeSpan.style.display = 'none';
                        }
                    }
                    overlay.remove();
                } else {
                    const err = await resp.text();
                    console.error('Save failed:', err);
                }
            } catch (err) {
                console.error('Failed to save timestamp:', err);
            }
        });
        
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.remove();
        });
        
        // Focus date input
        document.getElementById('ts-edit-date').focus();
    }
