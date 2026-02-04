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
