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
