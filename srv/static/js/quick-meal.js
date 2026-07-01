// Quick Meal — log food/drink with optional photo and AI calorie estimation

const input = document.getElementById('qm-input');
const description = document.getElementById('qm-description');
const submitBtn = document.getElementById('qm-submit');
const estimateBtn = document.getElementById('qm-estimate-btn');
const estimateStatus = document.getElementById('qm-estimate-status');
const preview = document.getElementById('qm-preview');
const previewContent = document.getElementById('qm-preview-content');
const toast = document.getElementById('qm-toast');
const dateDisplay = document.getElementById('qm-date');
const reestimateBtn = document.getElementById('qm-reestimate');

const photoBtn = document.getElementById('qm-photo-btn');
const photoInput = document.getElementById('qm-photo-input');
const photoPreview = document.getElementById('qm-photo-preview');
const photoImg = document.getElementById('qm-photo-img');
const photoRemove = document.getElementById('qm-photo-remove');

const calorieCard = document.getElementById('qm-calorie-card');
const calEmoji = document.getElementById('qm-cal-emoji');
const calValue = document.getElementById('qm-cal-value');
const calConf = document.getElementById('qm-cal-conf');
const calFood = document.getElementById('qm-cal-food');
const calNote = document.getElementById('qm-cal-note');

let currentImagePath = null;
let currentCalorieData = null;
let estimating = false;

const now = new Date();
const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const day = dayNames[now.getDay()];
dateDisplay.textContent = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${day}`;

function buildOrgTimestamp(d) {
    const ys = d.getFullYear();
    const ms = String(d.getMonth()+1).padStart(2,'0');
    const ds = String(d.getDate()).padStart(2,'0');
    const dy = dayNames[d.getDay()];
    const hm = String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
    return `<${ys}-${ms}-${ds} ${dy} ${hm}>`;
}

function escapeHtml(s) {
    const div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML;
}

function buildPreview() {
    const text = input.value.trim();
    const desc = description.value.trim();
    if (!text && !currentImagePath && !currentCalorieData) {
        preview.classList.remove('visible');
        submitBtn.disabled = true;
        return;
    }
    submitBtn.disabled = false;

    const ts = buildOrgTimestamp(now);
    let html = '';

    let heading = text;
    if (!heading && currentCalorieData && currentCalorieData.items && currentCalorieData.items.length > 0) {
        heading = currentCalorieData.items.map(i => i.food_name).join(', ');
    }
    if (!heading) heading = 'Meal';

    // heading
    html += `<span class="qe-heading">** ${escapeHtml(heading)}</span>\n`;
    // timestamp immediately after heading
    html += `   <span class="qe-timestamp">${escapeHtml(ts)}</span>\n`;

    // calorie data
    if (currentCalorieData) {
        if (currentCalorieData.total > 0) {
            html += `   <span class="qe-properties">:PROPERTIES:\n   :CALORIES: ${escapeHtml(String(currentCalorieData.total))}\n   :END:</span>\n`;
        }
        if (currentCalorieData.items && currentCalorieData.items.length > 0) {
            html += `   <span class="qe-item">| Item | kcal |</span>\n`;
            html += `   <span class="qe-item">|------+------|</span>\n`;
            for (const item of currentCalorieData.items) {
                html += `   <span class="qe-item">| ${escapeHtml(item.food_name)} | ${item.calories} |</span>\n`;
            }
            html += `   <span class="qe-item">|------+------|</span>\n`;
            html += `   <span class="qe-item">| *Total* | *${currentCalorieData.total}* |</span>\n`;
        }
    }

    if (currentImagePath) {
        html += `   <span class="qe-image">[[file:${escapeHtml(currentImagePath.replace('tmp-photos/', 'images/'))}]]</span>\n`;
    }

    if (desc) {
        html += `   <span class="qe-desc">${escapeHtml(desc)}</span>\n`;
    }

    previewContent.innerHTML = html;
    preview.classList.add('visible');
}

function refresh() {
    buildPreview();
    const hasContent = !!(input.value.trim() || currentImagePath || description.value.trim());
    estimateBtn.disabled = !hasContent || estimating;
}

input.addEventListener('input', refresh);
description.addEventListener('input', refresh);

// Photo
photoBtn.addEventListener('click', () => photoInput.click());

photoInput.addEventListener('change', async () => {
    const file = photoInput.files[0];
    if (!file) return;
    await uploadPhoto(file);
});

photoRemove.addEventListener('click', () => {
    currentImagePath = null;
    photoPreview.style.display = 'none';
    photoBtn.style.display = '';
    photoImg.src = '';
    refresh();
});

async function uploadPhoto(file) {
    showToast('Uploading...');
    let toUpload = file;
    if (file.type.startsWith('image/') && file.type !== 'image/gif') {
        try { toUpload = await compressImage(file, 1200); } catch (e) {}
    }
    const fd = new FormData();
    fd.append('image', toUpload, toUpload.name || 'photo.jpg');
    try {
        const resp = await fetch('/api/upload-image', { method: 'POST', body: fd });
        if (!resp.ok) throw new Error('Upload failed');
        const data = await resp.json();
        currentImagePath = data.path;
        photoImg.src = '/tmp-photos/' + currentImagePath.replace('tmp-photos/', '');
        photoPreview.style.display = '';
        photoBtn.style.display = 'none';
        refresh();
        showToast('Photo added');
    } catch (err) {
        showToast('Upload failed: ' + err.message);
    }
}

function compressImage(file, maxDim) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
            URL.revokeObjectURL(url);
            let { width, height } = img;
            if (width > maxDim || height > maxDim) {
                if (width > height) { height = height * maxDim / width; width = maxDim; }
                else { width = width * maxDim / height; height = maxDim; }
            }
            const canvas = document.createElement('canvas');
            canvas.width = width; canvas.height = height;
            canvas.getContext('2d').drawImage(img, 0, 0, width, height);
            canvas.toBlob(blob => {
                if (blob) resolve(new File([blob], file.name || 'photo.jpg', { type: 'image/jpeg' }));
                else reject(new Error('toBlob failed'));
            }, 'image/jpeg', 0.85);
        };
        img.onerror = () => reject(new Error('load failed'));
        img.src = url;
    });
}

// Calorie estimation
estimateBtn.addEventListener('click', doEstimate);
reestimateBtn.addEventListener('click', doEstimate);

async function doEstimate() {
    if (estimating) return;
    estimating = true;
    estimateBtn.disabled = true;
    estimateStatus.textContent = 'Asking AI...';
    calorieCard.style.display = 'none';

    const desc = description.value.trim() || input.value.trim();

    try {
        const resp = await fetch('/api/estimate-calorie', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                description: desc,
                imagePath: currentImagePath || '',
            }),
        });
        if (!resp.ok) throw new Error((await resp.text()) || 'Estimation failed');
        const data = await resp.json();
        currentCalorieData = data;

        const confEmoji = { low: '\u{1F937}', medium: '\u{1F44D}', high: '\u2705' }[data.confidence] || '\u{1F4CA}';
        const confLabel = { low: 'Rough guess', medium: 'Pretty sure', high: 'Confident' }[data.confidence] || data.confidence;
        calEmoji.textContent = confEmoji;
        calValue.textContent = data.total;
        calConf.textContent = confLabel;
        calConf.className = 'qm-calorie-conf qm-conf-' + (data.confidence || 'low');

        if (data.items && data.items.length > 0) {
            calFood.innerHTML = data.items.map(it =>
                `<span class="qm-item-row"><span class="qm-item-name">${escapeHtml(it.food_name)}</span><span class="qm-item-cals">~${it.calories} kcal</span></span>`
            ).join('');
        }
        calNote.textContent = data.note || '';
        calorieCard.style.display = '';
        estimateStatus.textContent = '';

        if (!input.value.trim() && data.items && data.items.length > 0) {
            input.value = data.items.map(i => i.food_name).join(', ');
        }
        refresh();
    } catch (err) {
        estimateStatus.textContent = 'Error: ' + err.message;
    } finally {
        estimating = false;
        refresh();
    }
}

// Submit
function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('visible');
    setTimeout(() => toast.classList.remove('visible'), 2000);
}

async function logMeal() {
    const text = input.value.trim();
    const desc = description.value.trim();
    if (!text && !currentImagePath && !currentCalorieData) return;

    submitBtn.disabled = true;
    submitBtn.textContent = 'Logging...';

    try {
        const resp = await fetch('/quick-meal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: text,
                description: desc,
                imagePath: currentImagePath || '',
                calorieData: currentCalorieData || null,
            }),
        });
        if (!resp.ok) throw new Error((await resp.text()) || 'Failed');
        showToast('\u2713 Logged!');

        input.value = '';
        description.value = '';
        currentImagePath = null;
        currentCalorieData = null;
        photoPreview.style.display = 'none';
        photoBtn.style.display = '';
        photoImg.src = '';
        calorieCard.style.display = 'none';
        estimateStatus.textContent = '';
        preview.classList.remove('visible');
        submitBtn.disabled = true;
        estimateBtn.disabled = true;
        input.focus();
    } catch (err) {
        showToast('Error: ' + err.message);
    } finally {
        submitBtn.textContent = 'Log it';
    }
}

submitBtn.addEventListener('click', logMeal);
input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !submitBtn.disabled) {
        e.preventDefault();
        logMeal();
    }
});
