let mediaRecorder = null;
let audioChunks = [];
let audioBlob = null;
let timerInterval = null;
let recordingStart = 0;
let isTranscribing = false;

const state = {
    photos: [],
    transcript: "",
    heading: "",
};

const dateInput = document.getElementById("entry-date");
const photoInput = document.getElementById("photo-input");
const photosGrid = document.getElementById("photos-grid");
const photosEmpty = document.getElementById("photos-empty");
const recordBtn = document.getElementById("record-btn");
const recordText = document.getElementById("record-text");
const recordingStatus = document.getElementById("recording-status");
const timerEl = document.getElementById("timer");
const audioPlayback = document.getElementById("audio-playback");
const headingInput = document.getElementById("heading-input");
const transcriptInput = document.getElementById("transcript-input");
const addBtn = document.getElementById("add-btn");
const processingEl = document.getElementById("processing");

init();

function init() {
    dateInput.value = toLocalISODate(new Date());
    dateInput.addEventListener("change", updateUI);
    photoInput.addEventListener("change", onPhotoSelect);
    recordBtn.addEventListener("click", toggleRecording);
    addBtn.addEventListener("click", addEntry);
    headingInput.addEventListener("input", syncFromInputs);
    transcriptInput.addEventListener("input", syncFromInputs);
    updateUI();
}

function toLocalISODate(date) {
    const tzOffset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - tzOffset).toISOString().slice(0, 10);
}

function syncFromInputs() {
    state.heading = headingInput.value.trim();
    state.transcript = transcriptInput.value.trim();
    updateUI();
}

function onPhotoSelect(event) {
    const files = Array.from(event.target.files || []);
    for (const file of files) {
        if (!file.type.startsWith("image/")) continue;
        const previewUrl = URL.createObjectURL(file);
        state.photos.push({ file, previewUrl });
    }
    photoInput.value = "";
    renderPhotos();
}

function renderPhotos() {
    photosGrid.innerHTML = "";
    if (state.photos.length === 0) {
        photosEmpty.classList.remove("hidden");
        return;
    }
    photosEmpty.classList.add("hidden");

    state.photos.forEach((photo, index) => {
        const item = document.createElement("div");
        item.className = "photo-item";
        item.innerHTML = `
            <img src="${photo.previewUrl}" alt="Selected photo ${index + 1}">
            <button type="button" class="photo-remove" data-index="${index}" aria-label="Remove photo">×</button>
        `;
        item.querySelector(".photo-remove")?.addEventListener("click", () => removePhoto(index));
        photosGrid.appendChild(item);
    });
}

function removePhoto(index) {
    const [removed] = state.photos.splice(index, 1);
    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
    renderPhotos();
}

async function toggleRecording() {
    if (isTranscribing) return;
    if (mediaRecorder && mediaRecorder.state === "recording") {
        stopRecording();
        return;
    }
    await startRecording();
}

async function startRecording() {
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
            ? "audio/webm;codecs=opus"
            : (MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4");

        mediaRecorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 24000 });
        audioChunks = [];

        mediaRecorder.ondataavailable = (event) => {
            if (event.data.size > 0) audioChunks.push(event.data);
        };

        mediaRecorder.onstop = () => {
            stream.getTracks().forEach((track) => track.stop());
            audioBlob = new Blob(audioChunks, { type: mimeType });
            const url = URL.createObjectURL(audioBlob);
            audioPlayback.src = url;
            audioPlayback.classList.add("show");
            recordingStatus.textContent = "Transcribing...";
            transcribeRecording();
        };

        mediaRecorder.start();
        recordBtn.classList.add("recording");
        recordText.textContent = "Tap to stop";
        recordingStatus.textContent = "Recording...";
        timerEl.textContent = "00:00";
        if (audioPlayback.src) {
            URL.revokeObjectURL(audioPlayback.src);
            audioPlayback.src = "";
        }
        audioPlayback.classList.remove("show");

        recordingStart = Date.now();
        timerInterval = setInterval(updateTimer, 100);
    } catch (err) {
        recordingStatus.textContent = "Microphone permission is required.";
    }
}

function stopRecording() {
    if (!mediaRecorder || mediaRecorder.state !== "recording") return;
    mediaRecorder.stop();
    clearInterval(timerInterval);
    recordBtn.classList.remove("recording");
    recordText.textContent = "Tap to record";
}

function updateTimer() {
    const seconds = Math.floor((Date.now() - recordingStart) / 1000);
    const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
    const ss = String(seconds % 60).padStart(2, "0");
    timerEl.textContent = `${mm}:${ss}`;
}

async function transcribeRecording() {
    if (!audioBlob || isTranscribing) {
        return;
    }
    isTranscribing = true;
    recordBtn.disabled = true;

    setProcessing(true, "Transcribing audio...");

    try {
        const formData = new FormData();
        formData.append("audio", audioBlob, "photojournal.webm");

        const transcribeResp = await fetch("/api/transcribe", {
            method: "POST",
            body: formData,
        });
        if (!transcribeResp.ok) {
            throw new Error(await transcribeResp.text());
        }

        const transcribeData = await transcribeResp.json();
        const newChunk = (transcribeData.transcript || "").trim();
        const existing = transcriptInput.value.trim();
        state.transcript = [existing, newChunk].filter(Boolean).join("\n\n");
        transcriptInput.value = state.transcript;

        if (newChunk) {
            setProcessing(true, "Generating heading...");
            const heading = await suggestHeading(state.transcript);
            if (!headingInput.value.trim()) {
                state.heading = heading;
                headingInput.value = heading;
            }
        }

        recordingStatus.textContent = "Transcription complete.";
    } catch (err) {
        alert("Transcription failed: " + err.message);
        recordingStatus.textContent = "Transcription failed.";
    } finally {
        isTranscribing = false;
        recordBtn.disabled = false;
        setProcessing(false);
        syncFromInputs();
    }
}

async function suggestHeading(text) {
    try {
        const resp = await fetch("/api/suggest-title-tags", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text }),
        });
        if (!resp.ok) return fallbackHeading(text);
        const data = await resp.json();
        return (data.title || "").trim() || fallbackHeading(text);
    } catch {
        return fallbackHeading(text);
    }
}

function fallbackHeading(text) {
    const firstSentence = text.split(/[\n.!?]/).map((s) => s.trim()).find(Boolean) || "Photo journal";
    return firstSentence.slice(0, 80);
}

async function addEntry() {
    syncFromInputs();

    if (!dateInput.value) {
        alert("Choose a date.");
        return;
    }
    if (!state.transcript) {
        alert("Transcribe your recording first.");
        return;
    }

    addBtn.disabled = true;
    addBtn.textContent = "Adding...";
    setProcessing(true, "Uploading photos...");

    try {
        const photoPaths = [];
        for (const photo of state.photos) {
            const compressed = await compressImage(photo.file);
            const path = await uploadPhoto(compressed);
            photoPaths.push(path);
        }

        setProcessing(true, "Saving entry...");
        const saveResp = await fetch("/api/photo-journal-add", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                date: dateInput.value,
                heading: state.heading || fallbackHeading(state.transcript),
                transcript: state.transcript,
                photos: photoPaths,
            }),
        });

        if (!saveResp.ok) {
            throw new Error(await saveResp.text());
        }

        const data = await saveResp.json();
        window.location.href = `/note/${data.id}/edit?focus=end`;
    } catch (err) {
        alert("Failed to add entry: " + err.message);
        addBtn.disabled = false;
        addBtn.textContent = "Add";
        setProcessing(false);
    }
}

async function uploadPhoto(file) {
    const formData = new FormData();
    formData.append("image", file);

    const response = await fetch("/api/upload-image", {
        method: "POST",
        body: formData,
    });

    if (!response.ok) {
        throw new Error(await response.text());
    }

    const data = await response.json();
    return data.path;
}

function compressImage(file, maxDimension = 2000, quality = 0.85) {
    return new Promise((resolve) => {
        if (file.type === "image/gif") {
            resolve(file);
            return;
        }

        const img = new Image();
        const url = URL.createObjectURL(file);

        img.onload = () => {
            URL.revokeObjectURL(url);
            let { width, height } = img;
            if (width > maxDimension || height > maxDimension) {
                if (width > height) {
                    height = Math.round((height * maxDimension) / width);
                    width = maxDimension;
                } else {
                    width = Math.round((width * maxDimension) / height);
                    height = maxDimension;
                }
            }

            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
                resolve(file);
                return;
            }
            ctx.drawImage(img, 0, 0, width, height);

            canvas.toBlob((blob) => {
                if (!blob) {
                    resolve(file);
                    return;
                }
                resolve(new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), {
                    type: "image/jpeg",
                    lastModified: file.lastModified,
                }));
            }, "image/jpeg", quality);
        };

        img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(file);
        };

        img.src = url;
    });
}

function setProcessing(show, text) {
    if (text) processingEl.textContent = text;
    processingEl.classList.toggle("hidden", !show);
}

function updateUI() {
    addBtn.disabled = !dateInput.value || !state.transcript;
}
