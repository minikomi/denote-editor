// Shared view functionality - presentational only, no API calls
// Used by both main app and static published site

(function() {
    // ===================
    // Image Modal & Grid
    // ===================
    
    const modal = document.getElementById('image-modal');
    const modalContainer = document.getElementById('image-modal-container');
    const modalImgs = modalContainer ? modalContainer.querySelectorAll('.image-modal-img') : [];
    const modalClose = document.getElementById('image-modal-close');
    
    if (!modal || modalImgs.length < 2) return;
    
    // Image gallery state
    let currentImages = [];
    let currentIndex = 0;
    let activeImgIndex = 0; // Which of the two img elements is active
    let savedScrollY = 0;
    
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
    
    // Get all images for navigation
    const allImages = Array.from(document.querySelectorAll('.zen-view-body img.org-image'));
    
    // Create nav buttons
    const prevBtn = document.createElement('button');
    prevBtn.className = 'image-modal-nav image-modal-prev';
    prevBtn.innerHTML = '‹';
    prevBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        showPrev();
    });
    
    const nextBtn = document.createElement('button');
    nextBtn.className = 'image-modal-nav image-modal-next';
    nextBtn.innerHTML = '›';
    nextBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        showNext();
    });
    
    modal.appendChild(prevBtn);
    modal.appendChild(nextBtn);
    
    function updateNav() {
        prevBtn.style.display = currentImages.length > 1 ? '' : 'none';
        nextBtn.style.display = currentImages.length > 1 ? '' : 'none';
    }
    
    function showImage(index, direction = 0) {
        const wasIndex = currentIndex;
        if (index < 0) index = currentImages.length - 1;
        if (index >= currentImages.length) index = 0;
        if (index === wasIndex) return;
        
        currentIndex = index;
        
        const currentImg = modalImgs[activeImgIndex];
        const nextImg = modalImgs[1 - activeImgIndex];
        
        // Preload next image
        nextImg.src = currentImages[index];
        
        if (direction !== 0) {
            // Current image slides out in direction of travel
            currentImg.classList.add(direction > 0 ? 'slide-left' : 'slide-right');
            currentImg.classList.remove('active');
            
            // Next image: disable transition, position off-screen, then animate in
            nextImg.style.transition = 'none';
            nextImg.classList.remove('active', 'slide-left', 'slide-right');
            nextImg.classList.add(direction > 0 ? 'slide-right' : 'slide-left');
            nextImg.offsetHeight; // Force reflow
            
            // Re-enable transition and slide in
            nextImg.style.transition = '';
            nextImg.classList.remove('slide-left', 'slide-right');
            nextImg.classList.add('active');
            
            // Swap active
            activeImgIndex = 1 - activeImgIndex;
        } else {
            // Initial load - no animation
            currentImg.classList.remove('active', 'slide-left', 'slide-right');
            nextImg.src = currentImages[index];
            nextImg.classList.remove('slide-left', 'slide-right');
            nextImg.classList.add('active');
            activeImgIndex = 1 - activeImgIndex;
        }
    }
    
    function showPrev() {
        showImage(currentIndex - 1, -1);
    }
    
    function showNext() {
        showImage(currentIndex + 1, 1);
    }
    
    // Helper to get full-res URL for modal viewing
    function getFullResUrl(src) {
        // Add ?full=1 to get original resolution
        const url = new URL(src, window.location.origin);
        url.searchParams.set('full', '1');
        return url.toString();
    }

    // Handle image clicks - open modal
    allImages.forEach((img, idx) => {
        img.addEventListener('click', () => {
            // Find images in the same grid, or just this image if not in grid
            const grid = img.closest('.org-image-grid');
            if (grid) {
                currentImages = Array.from(grid.querySelectorAll('img.org-image')).map(i => getFullResUrl(i.src));
                currentIndex = Array.from(grid.querySelectorAll('img.org-image')).indexOf(img);
                if (currentIndex === -1) currentIndex = 0;
            } else {
                currentImages = [getFullResUrl(img.src)];
                currentIndex = 0;
            }
            // Reset state
            modalImgs.forEach(m => m.classList.remove('active', 'slide-left', 'slide-right'));
            activeImgIndex = 0;
            modalImgs[0].src = currentImages[currentIndex];
            modalImgs[0].classList.add('active');
            modal.classList.add('open');
            lockScroll();
            updateNav();
        });
    });
    
    function lockScroll() {
        savedScrollY = window.scrollY;
        document.documentElement.classList.add('modal-open');
        document.documentElement.style.top = `-${savedScrollY}px`;
    }
    
    function unlockScroll() {
        document.documentElement.classList.remove('modal-open');
        document.documentElement.style.top = '';
        window.scrollTo(0, savedScrollY);
    }
    
    // Close modal
    function closeModal() {
        modal.classList.remove('open');
        unlockScroll();
        modalImgs.forEach(m => {
            m.src = '';
            m.classList.remove('active', 'slide-left', 'slide-right');
        });
        currentImages = [];
        currentIndex = 0;
    }
    
    if (modalClose) {
        modalClose.addEventListener('click', closeModal);
    }
    modal.addEventListener('click', (e) => {
        if (e.target === modal || e.target === modalImg) closeModal();
    });
    
    // Keyboard navigation
    document.addEventListener('keydown', (e) => {
        if (!modal.classList.contains('open')) return;
        
        if (e.key === 'Escape') {
            closeModal();
        } else if (e.key === 'ArrowLeft') {
            showPrev();
        } else if (e.key === 'ArrowRight') {
            showNext();
        }
    });
    
    // Swipe support
    let touchStartX = 0;
    let touchStartY = 0;
    
    modal.addEventListener('touchstart', (e) => {
        touchStartX = e.changedTouches[0].screenX;
        touchStartY = e.changedTouches[0].screenY;
    }, { passive: false });
    
    modal.addEventListener('touchmove', (e) => {
        // Only block single-finger moves (scrolling), allow multi-touch (pinch zoom)
        if (e.touches.length === 1) {
            e.preventDefault();
        }
    }, { passive: false });
    
    modal.addEventListener('touchend', (e) => {
        const touchEndX = e.changedTouches[0].screenX;
        const touchEndY = e.changedTouches[0].screenY;
        const diffX = touchStartX - touchEndX;
        const diffY = touchStartY - touchEndY;
        
        // Horizontal swipe for navigation
        if (Math.abs(diffX) > 50 && Math.abs(diffX) > Math.abs(diffY)) {
            if (diffX > 0) {
                showNext(); // Swipe left = next
            } else {
                showPrev(); // Swipe right = prev
            }
        }
    }, { passive: true });
    
    // ===================
    // Heading Fold Cycling
    // ===================
    
    const cycleBtn = document.getElementById('cycle-btn');
    const folds = document.querySelectorAll('.org-fold');
    
    if (!cycleBtn) return;
    
    // Find all unique header levels in the document
    const levelSet = new Set();
    folds.forEach(fold => {
        const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '1');
        levelSet.add(level);
    });
    const levels = Array.from(levelSet).sort((a, b) => a - b);
    
    // States: 0..n-1 = fold at level[i], n = all open
    // Start at the "all open" state (last state)
    let foldState = levels.length;
    let isProgrammaticChange = false;
    
    function updateFoldState() {
        isProgrammaticChange = true;
        
        if (foldState < levels.length) {
            // Fold at specific level: open levels above, close this level and below
            const foldLevel = levels[foldState];
            folds.forEach(fold => {
                const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '1');
                if (level < foldLevel) {
                    fold.setAttribute('open', '');
                } else {
                    fold.removeAttribute('open');
                }
            });
        } else {
            // All open (except level 5+ which stay closed by default)
            folds.forEach(fold => {
                const level = parseInt(fold.className.match(/org-fold-(\d)/)?.[1] || '1');
                if (level >= 5) {
                    fold.removeAttribute('open');
                } else {
                    fold.setAttribute('open', '');
                }
            });
        }
        
        // Update button icon
        const isAllOpen = foldState === levels.length;
        cycleBtn.textContent = isAllOpen ? '▾' : '▸';
        if (foldState < levels.length) {
            cycleBtn.title = `H${levels[foldState]}+ collapsed`;
        } else {
            cycleBtn.title = 'All expanded';
        }
        
        setTimeout(() => { isProgrammaticChange = false; }, 0);
    }
    
    // Start with all expanded
    if (folds.length > 0) {
        updateFoldState();
        cycleBtn.style.display = '';
    } else {
        cycleBtn.style.display = 'none';
    }
    
    cycleBtn.addEventListener('click', () => {
        foldState = (foldState + 1) % (levels.length + 1);
        updateFoldState();
    });

    // Reset to first state when user manually toggles a fold
    folds.forEach(fold => {
        fold.addEventListener('toggle', () => {
            if (!isProgrammaticChange) {
                foldState = 0;
            }
        });
    });
})();
