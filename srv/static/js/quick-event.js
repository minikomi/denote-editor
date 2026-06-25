// Quick Event - super-fast event logging to today's journal
// Format: *** Title\n   <YYYY-MM-DD Mon HH:MM>\n under ** Events section

const input = document.getElementById('qe-input');
const submitBtn = document.getElementById('qe-submit');
const preview = document.getElementById('qe-preview');
const previewContent = document.getElementById('qe-preview-content');
const toast = document.getElementById('qe-toast');
const dateDisplay = document.getElementById('qe-date');

// Show today's date
const now = new Date();
const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = dayNames[now.getDay()];
const dateStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${day}`;
dateDisplay.textContent = dateStr;

function buildOrgTimestamp(d) {
    const ys = d.getFullYear();
    const ms = String(d.getMonth()+1).padStart(2,'0');
    const ds = String(d.getDate()).padStart(2,'0');
    const day = dayNames[d.getDay()];
    const hm = String(d.getHours()).padStart(2,'0') + ':' + String(d.getMinutes()).padStart(2,'0');
    return `<${ys}-${ms}-${ds} ${day} ${hm}>`;
}

function updatePreview() {
    const text = input.value.trim();
    if (!text) {
        preview.classList.remove('visible');
        submitBtn.disabled = true;
        return;
    }
    submitBtn.disabled = false;
    const ts = buildOrgTimestamp(now);
    // Show the org-formatted preview
    const html = `<span class="qe-heading">*** ${escapeHtml(text)}</span>\n   <span class="qe-timestamp">${escapeHtml(ts)}</span>`;
    previewContent.innerHTML = '<span class="qe-section-label">** Events</span>\n' + html;
    preview.classList.add('visible');
}

function escapeHtml(s) {
    const div = document.createElement('div');
    div.textContent = s;
    return div.innerHTML;
}

input.addEventListener('input', updatePreview);

function showToast(msg) {
    toast.textContent = msg;
    toast.classList.add('visible');
    setTimeout(() => toast.classList.remove('visible'), 2000);
}

async function logEvent() {
    const text = input.value.trim();
    if (!text) return;
    
    submitBtn.disabled = true;
    submitBtn.textContent = 'Logging...';
    
    try {
        const resp = await fetch('/quick-event', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: text })
        });
        
        if (!resp.ok) {
            const err = await resp.text();
            throw new Error(err || 'Failed');
        }
        
        showToast('\u2713 Logged!');
        input.value = '';
        preview.classList.remove('visible');
        submitBtn.disabled = true;
        input.focus();
    } catch (err) {
        console.error('Event log failed:', err);
        showToast('Error: ' + err.message);
    } finally {
        submitBtn.textContent = 'Log it';
    }
}

submitBtn.addEventListener('click', logEvent);
input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !submitBtn.disabled) {
        e.preventDefault();
        logEvent();
    }
});