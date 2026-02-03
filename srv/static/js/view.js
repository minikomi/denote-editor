(function() {
    // ===================
    // Image Modal & Grid
    // ===================
    
    const modal = document.getElementById('image-modal');
    const modalImg = document.getElementById('image-modal-img');
    const modalClose = document.getElementById('image-modal-close');
    
    // Group consecutive images into grids
    function groupConsecutiveImages(container) {
        if (!container) return;
        
        const children = Array.from(container.children);
        
        for (const child of children) {
            // Recurse into details/fold elements
            if (child.tagName === 'DETAILS') {
                groupConsecutiveImages(child);
                continue;
            }
            
            // Check if this paragraph contains multiple images (separated by BR)
            if (child.tagName === 'P') {
                const images = Array.from(child.querySelectorAll('img.org-image'));
                
                if (images.length >= 2) {
                    // Create grid and move images into it
                    const grid = document.createElement('div');
                    grid.className = 'org-image-grid';
                    
                    images.forEach(img => {
                        grid.appendChild(img);
                    });
                    
                    // Replace paragraph content with grid
                    child.innerHTML = '';
                    child.appendChild(grid);
                }
            }
        }
    }
    
    groupConsecutiveImages(document.querySelector('.zen-view-body'));
    
    // Handle image clicks - open modal
    document.querySelectorAll('.zen-view-body img.org-image').forEach(img => {
        img.addEventListener('click', () => {
            modalImg.src = img.src;
            modal.classList.add('open');
        });
    });
    
    // Close modal
    function closeModal() {
        modal.classList.remove('open');
        modalImg.src = '';
    }
    
    modalClose.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('open')) {
            closeModal();
        }
    });
    
    // ===================
    // Heading Fold Cycling
    // ===================
    
    const cycleBtn = document.getElementById('cycle-btn');
    const folds = document.querySelectorAll('.org-fold');
    
    // States: 0 = all closed, 1 = level 2 open, 2 = all open
    let foldState = 2; // Start with all expanded
    
    function updateFoldState() {
        folds.forEach(fold => {
            const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '2');
            if (foldState === 0) {
                // All closed
                fold.removeAttribute('open');
            } else if (foldState === 1) {
                // Only top-level (level 2) open
                if (level === 2) {
                    fold.setAttribute('open', '');
                } else {
                    fold.removeAttribute('open');
                }
            } else {
                // All open
                fold.setAttribute('open', '');
            }
        });
        
        // Update button icon
        const icons = ['▸', '▾', '▾'];
        cycleBtn.textContent = icons[foldState];
        cycleBtn.title = ['All collapsed', 'Top-level open', 'All expanded'][foldState];
    }
    
    // Start with all closed (state 0)
    if (folds.length > 0) {
        updateFoldState();
        cycleBtn.style.display = '';
    } else {
        cycleBtn.style.display = 'none';
    }
    
    cycleBtn.addEventListener('click', () => {
        foldState = (foldState + 1) % 3;
        updateFoldState();
    });

    // Reset to "all closed" when user manually toggles a fold
    folds.forEach(fold => {
        fold.addEventListener('toggle', () => {
            foldState = 0;
        });
    });

    // ===================
    // TODO/Checkbox Toggle
    // ===================
    
    document.querySelector('.zen-view-body').addEventListener('click', async (e) => {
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

    // Load embedded maps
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
