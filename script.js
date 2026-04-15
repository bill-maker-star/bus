let savedDestinations = [];
let savedBusInfo = {};
let qrVerifierStream = null;
let qrVerifierRunning = false;
let qrVerifierFrameId = null;
let qrVerifierFrameBusy = false;
let qrLastScanAt = 0;
let qrLastScanValue = '';
let qrDetector = null;
let pendingTicketContext = null;
let paymentCountdownInterval = null;

if ('BarcodeDetector' in window) {
    try {
        qrDetector = new BarcodeDetector({ formats: ['qr_code'] });
    } catch (error) {
        qrDetector = null;
    }
}

// Hamburger Toggle
document.getElementById('mobile-menu').addEventListener('click', () => {
    document.querySelector('.nav-menu').classList.toggle('active');
});

// Section Switch
function showSection(id) {
    document.querySelectorAll('.content-section').forEach(s => s.style.display = 'none');
    document.getElementById(id).style.display = 'block';
    document.querySelector('.nav-menu').classList.remove('active');
    if (id === 'dynamic-section') initDynamic();
    if (id === 'qr-verify-section') initQrVerifier();
    else stopQrVerifierCamera();
}

// Initialize Dynamic Section
function initDynamic() {
    const now = new Date();
    const busNum = document.getElementById('busNumber')?.value || "BUS";
    const timestamp = now.toISOString().slice(0, 10).replace(/-/g, "") +
        now.getHours().toString().padStart(2, '0') +
        now.getMinutes().toString().padStart(2, '0') +
        now.getSeconds().toString().padStart(2, '0');

    document.getElementById('busId').value = (busNum || "BUS") + timestamp;
    document.getElementById('currentDate').value = now.toLocaleDateString('en-GB');
    updateDestDropdown();
}

// Update Destination Dropdown
function updateDestDropdown() {
    const select = document.getElementById('destSelect');
    select.innerHTML = '<option value="">Select Destination</option>';
    savedDestinations.forEach((item) => {
        const opt = document.createElement('option');
        opt.value = item.prize;
        opt.dataset.from = item.from;
        opt.dataset.to = item.to;
        opt.textContent = `${item.from} \u2192 ${item.to}`;
        select.appendChild(opt);
    });
}

// Passenger Count + Total Price Calculation
function updateCalculations() {
    const type = document.getElementById('typeSelect').value;
    const countInput = document.getElementById('passengerCount');
    const prizePerPerson = parseFloat(document.getElementById('destSelect').value) || 0;

    if (type === 'solo') countInput.value = 1;
    else if (type === 'duo') countInput.value = 2;
    else if (type === 'triple') countInput.value = 3;

    countInput.readOnly = (type !== 'bulk');
    const total = (parseFloat(countInput.value) || 0) * prizePerPerson;
    document.getElementById('totalPrice').value = total > 0 ? '\u20B9' + total : "";
}

// Bus Info Save/Edit
document.getElementById('saveBusBtn').addEventListener('click', () => {
    savedBusInfo = {
        name: document.getElementById('busName').value,
        number: document.getElementById('busNumber').value,
        driver: document.getElementById('driverName').value,
        conductor: document.getElementById('conductorName').value
    };
    document.querySelectorAll('.bus-field').forEach(i => i.disabled = true);
    document.getElementById('saveBusBtn').style.display = 'none';
    document.getElementById('editBusBtn').style.display = 'block';
});

document.getElementById('editBusBtn').addEventListener('click', () => {
    document.querySelectorAll('.bus-field').forEach(i => i.disabled = false);
    document.getElementById('saveBusBtn').style.display = 'block';
    document.getElementById('editBusBtn').style.display = 'none';
});

// Destination Save/Edit
document.getElementById('saveDestBtn').addEventListener('click', () => {
    savedDestinations = [];
    document.querySelectorAll('.dest-row').forEach(row => {
        const f = row.querySelector('.from-loc')?.value;
        const t = row.querySelector('.to-loc')?.value;
        const p = row.querySelector('.prize-val')?.value;
        if (f && t && p) savedDestinations.push({ from: f, to: t, prize: p });
    });
    document.querySelectorAll('.dest-field').forEach(i => i.disabled = true);
    document.getElementById('saveDestBtn').style.display = 'none';
    document.getElementById('editDestBtn').style.display = 'block';
    alert("Destinations saved!");
});

document.getElementById('editDestBtn').addEventListener('click', () => {
    document.querySelectorAll('.dest-field').forEach(i => i.disabled = false);
    document.getElementById('saveDestBtn').style.display = 'block';
    document.getElementById('editDestBtn').style.display = 'none';
});

// Add More Destinations
document.getElementById('addDestBtn').addEventListener('click', () => {
    const div = document.createElement('div');
    div.classList.add('dest-row');
    div.innerHTML = `
        <input type="text" class="dest-field from-loc" placeholder="FROM">
        <input type="text" class="dest-field to-loc" placeholder="TO">
        <input type="number" class="dest-field prize-val" placeholder="PRIZE">
        <button type="button" class="delete-btn" onclick="this.parentElement.remove()">\u2716</button>`;
    document.getElementById('destination-list').appendChild(div);
});

// ===================== QR VERIFIER =====================

function setQrStatus(message) {
    const statusEl = document.getElementById('qrScanStatus');
    if (statusEl) statusEl.textContent = message;
}

function setQrDecodedOutput(message) {
    const outputEl = document.getElementById('qrDecodedData');
    if (outputEl) outputEl.textContent = message;
}

function initQrVerifier() {
    const busPassword = document.getElementById('busPassword')?.value || '';
    const verifyPassword = document.getElementById('verifyPassword');
    if (verifyPassword && !verifyPassword.value && busPassword) {
        verifyPassword.value = busPassword;
    }
    if (!qrVerifierRunning) {
        setQrStatus('Camera not started.');
    }
}

function base64ToBytes(base64Value) {
    const binary = atob(base64Value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

async function decryptQrPayloadAES256(encryptedPayload, password) {
    if (!encryptedPayload?.startsWith('v1:')) {
        throw new Error('Invalid encrypted QR format');
    }

    const parts = encryptedPayload.split(':');
    if (parts.length !== 3) {
        throw new Error('Corrupted encrypted QR data');
    }

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const passwordHash = await window.crypto.subtle.digest('SHA-256', encoder.encode(password));
    const aesKey = await window.crypto.subtle.importKey(
        'raw',
        passwordHash,
        { name: 'AES-GCM' },
        false,
        ['decrypt']
    );

    const iv = base64ToBytes(parts[1]);
    const encryptedBytes = base64ToBytes(parts[2]);
    const decryptedBuffer = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        aesKey,
        encryptedBytes
    );
    return decoder.decode(decryptedBuffer);
}

function formatDecodedTicketData(rawData) {
    const values = String(rawData || '').split('|');
    const labels = [
        'Bus Name',
        'Bus Number',
        'Driver Name',
        'Conductor Name',
        'Ticket ID',
        'Passenger Name',
        'Seat No',
        'Type',
        'Route',
        'Fare'
    ];

    const lines = values.map((value, index) => {
        const label = labels[index] || `Field ${index + 1}`;
        return `${label} - [${value}]`;
    });

    return lines.join('\n');
}

async function readQrFromVideoFrame(videoEl, canvasEl) {
    if (qrDetector) {
        const codes = await qrDetector.detect(videoEl);
        if (codes.length > 0 && codes[0].rawValue) {
            return codes[0].rawValue;
        }
    }

    if (window.jsQR && canvasEl && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        canvasEl.width = videoEl.videoWidth;
        canvasEl.height = videoEl.videoHeight;
        const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);
        const imageData = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
        const code = window.jsQR(imageData.data, imageData.width, imageData.height, {
            inversionAttempts: 'dontInvert'
        });
        if (code?.data) {
            return code.data;
        }
    }

    return '';
}

async function handleQrScanResult(rawValue) {
    const password = document.getElementById('verifyPassword')?.value || '';
    if (!password) {
        setQrStatus('Enter password to decode scanned QR data.');
        return;
    }

    try {
        const decrypted = await decryptQrPayloadAES256(rawValue, password);
        const formatted = formatDecodedTicketData(decrypted);
        setQrDecodedOutput(formatted);
        setQrStatus('QR scanned and decoded. Keep scanning for next ticket...');
    } catch (error) {
        setQrStatus('QR scanned, but password is wrong or data is invalid.');
    }
}

async function qrVerifierLoop() {
    if (!qrVerifierRunning) return;

    const videoEl = document.getElementById('qrVideo');
    const canvasEl = document.getElementById('qrCanvas');
    if (!videoEl) {
        stopQrVerifierCamera();
        return;
    }

    if (videoEl.readyState < 2) {
        qrVerifierFrameId = requestAnimationFrame(qrVerifierLoop);
        return;
    }

    if (qrVerifierFrameBusy) {
        qrVerifierFrameId = requestAnimationFrame(qrVerifierLoop);
        return;
    }

    qrVerifierFrameBusy = true;
    try {
        const qrValue = await readQrFromVideoFrame(videoEl, canvasEl);
        const now = Date.now();
        if (qrValue) {
            const isSameRecentValue = qrValue === qrLastScanValue && (now - qrLastScanAt) < 1000;
            if (!isSameRecentValue) {
                qrLastScanValue = qrValue;
                qrLastScanAt = now;
                await handleQrScanResult(qrValue);
            }
        }
    } catch (error) {
        setQrStatus('Scanning error. Keep camera steady and try again.');
    } finally {
        qrVerifierFrameBusy = false;
    }

    qrVerifierFrameId = requestAnimationFrame(qrVerifierLoop);
}

async function startQrVerifierCamera() {
    if (qrVerifierRunning) {
        setQrStatus('Camera is already running.');
        return;
    }

    const videoEl = document.getElementById('qrVideo');
    if (!videoEl) return;

    const isQrDetectorAvailable = Boolean(qrDetector || window.jsQR);
    if (!isQrDetectorAvailable) {
        setQrStatus('QR scanner is not supported on this browser.');
        return;
    }

    try {
        qrVerifierStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false
        });
        videoEl.srcObject = qrVerifierStream;
        await videoEl.play();
        qrVerifierRunning = true;
        qrLastScanAt = 0;
        qrLastScanValue = '';
        setQrStatus('Camera started. Point the QR code in frame...');
        qrVerifierFrameId = requestAnimationFrame(qrVerifierLoop);
    } catch (error) {
        setQrStatus('Camera access denied or unavailable.');
    }
}

function stopQrVerifierCamera() {
    qrVerifierRunning = false;
    if (qrVerifierFrameId) {
        cancelAnimationFrame(qrVerifierFrameId);
        qrVerifierFrameId = null;
    }
    if (qrVerifierStream) {
        qrVerifierStream.getTracks().forEach(track => track.stop());
        qrVerifierStream = null;
    }
    const videoEl = document.getElementById('qrVideo');
    if (videoEl) {
        videoEl.srcObject = null;
    }
}

const startQrCameraBtn = document.getElementById('startQrCameraBtn');
if (startQrCameraBtn) {
    startQrCameraBtn.addEventListener('click', startQrVerifierCamera);
}

window.addEventListener('beforeunload', stopQrVerifierCamera);

function normalizeAmountNumber(totalPriceText) {
    const clean = String(totalPriceText || '').replace(/[^\d.]/g, '');
    const value = parseFloat(clean);
    return Number.isFinite(value) ? value : 0;
}

function buildUpiPaymentUri(ticketData) {
    const amount = normalizeAmountNumber(ticketData.totalPrice).toFixed(2);
    const pa = 'abhay-io@sbi';
    const pn = ticketData.busName || 'Bus Ticket';
    const tn = `TICKET-${ticketData.ticketId}`;
    return `upi://pay?pa=${encodeURIComponent(pa)}&pn=${encodeURIComponent(pn)}&am=${encodeURIComponent(amount)}&cu=INR&tn=${encodeURIComponent(tn)}`;
}

function clearPaymentCountdown() {
    if (paymentCountdownInterval) {
        clearInterval(paymentCountdownInterval);
        paymentCountdownInterval = null;
    }
}

function hidePaymentSessionModal() {
    clearPaymentCountdown();
    const modal = document.getElementById('paymentSessionModal');
    if (modal) modal.style.display = 'none';
    document.body.style.overflow = '';
}

function startPaymentCountdownAndOpenTicket() {
    const content = document.getElementById('paymentSessionContent');
    const countdownWrap = document.getElementById('paymentCountdownWrap');
    const countdownValue = document.getElementById('paymentCountdownValue');
    if (!content || !countdownWrap || !countdownValue) return;

    content.style.display = 'none';
    countdownWrap.style.display = 'flex';
    let current = 3;
    countdownValue.textContent = String(current);
    clearPaymentCountdown();

    paymentCountdownInterval = setInterval(() => {
        current -= 1;
        if (current <= 0) {
            clearPaymentCountdown();
            hidePaymentSessionModal();
            openTicketPreview(true, pendingTicketContext);
            pendingTicketContext = null;
            return;
        }
        countdownValue.textContent = String(current);
    }, 1000);
}

function showPaymentSession(ticketData) {
    const modal = document.getElementById('paymentSessionModal');
    const titleEl = document.getElementById('paymentSessionTitle');
    const qrWrap = document.getElementById('paymentQrWrap');
    const qrImg = document.getElementById('paymentUpiQr');
    const check = document.getElementById('paymentConfirmCheckbox');
    const checkText = document.getElementById('paymentConfirmText');
    const content = document.getElementById('paymentSessionContent');
    const countdownWrap = document.getElementById('paymentCountdownWrap');
    const confirmBtn = document.getElementById('paymentConfirmBtn');

    if (!modal || !check || !checkText || !content || !countdownWrap || !titleEl || !qrWrap || !qrImg || !confirmBtn) return;

    pendingTicketContext = ticketData;
    clearPaymentCountdown();
    titleEl.textContent = 'Payment Session';
    content.style.display = 'block';
    countdownWrap.style.display = 'none';
    check.checked = false;
    confirmBtn.disabled = true;

    if (ticketData.paymentMode.toLowerCase() === 'online') {
        checkText.textContent = 'I confirm that I received payment in my bank account.';
        qrWrap.style.display = 'flex';
        const upiUri = buildUpiPaymentUri(ticketData);
        qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(upiUri)}`;
    } else {
        checkText.textContent = 'I confirm that I received cash from the passenger.';
        qrWrap.style.display = 'none';
        qrImg.removeAttribute('src');
    }

    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
}

function getTicketDataSnapshot() {
    const busName = document.getElementById('busName')?.value || savedBusInfo.name || "BUS NAME";
    const busNumber = document.getElementById('busNumber')?.value || savedBusInfo.number || "BR00 0000";
    const passengerName = document.getElementById('passengerName')?.value || "PASSENGER";
    const seatNo = document.getElementById('seatNo')?.value || "--";
    const paymentMode = document.getElementById('paymentMode')?.value || "Cash";
    const totalPrice = (document.getElementById('totalPrice')?.value || '').replace(/[^\d.]/g, '') || "0";
    const typeSelect = document.getElementById('typeSelect')?.value || "solo";
    const passengerCount = document.getElementById('passengerCount')?.value || "1";

    const destSelect = document.getElementById('destSelect');
    const selectedOpt = destSelect?.options[destSelect.selectedIndex];
    const fromLoc = selectedOpt?.dataset.from || "FROM";
    const toLoc = selectedOpt?.dataset.to || "TO";

    function pad(n) { return String(n).padStart(2, '0'); }
    const now = new Date();
    const dd = pad(now.getDate()), mo = pad(now.getMonth() + 1), yy = now.getFullYear();
    const hh = pad(now.getHours()), mm = pad(now.getMinutes()), ss = pad(now.getSeconds());
    const dateStr = `${dd}/${mo}/${yy}`;
    const timeStr = `${hh}:${mm}:${ss}`;
    const busNumClean = busNumber.replace(/\s/g, '');
    const ticketId = busNumClean + yy + mo + dd + hh + mm + ss;
    const driverName = document.getElementById('driverName')?.value || savedBusInfo.driver || "DRIVER";
    const conductorName = document.getElementById('conductorName')?.value || savedBusInfo.conductor || "CONDUCTOR";

    return {
        busName,
        busNumber,
        passengerName,
        seatNo,
        paymentMode,
        totalPrice,
        typeSelect,
        passengerCount,
        fromLoc,
        toLoc,
        dateStr,
        timeStr,
        ticketId,
        driverName,
        conductorName
    };
}

const paymentConfirmBtn = document.getElementById('paymentConfirmBtn');
if (paymentConfirmBtn) {
    paymentConfirmBtn.addEventListener('click', () => {
        const check = document.getElementById('paymentConfirmCheckbox');
        if (!check?.checked) {
            alert('Please tick the checkbox to confirm payment.');
            return;
        }
        startPaymentCountdownAndOpenTicket();
    });
}

const paymentConfirmCheckbox = document.getElementById('paymentConfirmCheckbox');
if (paymentConfirmCheckbox && paymentConfirmBtn) {
    paymentConfirmCheckbox.addEventListener('change', () => {
        paymentConfirmBtn.disabled = !paymentConfirmCheckbox.checked;
    });
}

// ===================== TICKET GENERATION =====================

function bytesToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
}

async function encryptQrPayloadAES256(payload, password) {
    if (!window.crypto?.subtle) {
        throw new Error('Web Crypto API not supported');
    }

    const encoder = new TextEncoder();
    const passwordHash = await window.crypto.subtle.digest('SHA-256', encoder.encode(password));
    const aesKey = await window.crypto.subtle.importKey(
        'raw',
        passwordHash,
        { name: 'AES-GCM' },
        false,
        ['encrypt']
    );

    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encryptedBuffer = await window.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        aesKey,
        encoder.encode(payload)
    );

    const encryptedBytes = new Uint8Array(encryptedBuffer);
    return `v1:${bytesToBase64(iv)}:${bytesToBase64(encryptedBytes)}`;
}

async function openTicketPreview(fromPaymentGate = false, existingTicketData = null) {
    const ticketData = existingTicketData || getTicketDataSnapshot();
    const {
        busName,
        busNumber,
        passengerName,
        seatNo,
        paymentMode,
        totalPrice,
        typeSelect,
        passengerCount,
        fromLoc,
        toLoc,
        dateStr,
        timeStr,
        ticketId,
        driverName,
        conductorName
    } = ticketData;

    if (!fromPaymentGate) {
        showPaymentSession(ticketData);
        return;
    }

    const cleanQr = (v) => String(v ?? '').replace(/\|/g, '/').trim();
    const qrPayload = [
        cleanQr(busName),
        cleanQr(busNumber),
        cleanQr(driverName),
        cleanQr(conductorName),
        cleanQr(ticketId),
        cleanQr(passengerName),
        cleanQr(seatNo),
        `${cleanQr(typeSelect)}(${cleanQr(passengerCount || "1")})`,
        `${cleanQr(fromLoc)}to${cleanQr(toLoc)}`,
        `${cleanQr(totalPrice || "0")}rs`
    ].join('|');
    const busPassword = document.getElementById('busPassword')?.value || '';
    if (!busPassword) {
        alert("Bus password required. Please enter password in Bus Information.");
        return;
    }

    let encryptedQrData = '';
    try {
        encryptedQrData = await encryptQrPayloadAES256(qrPayload, busPassword);
    } catch (error) {
        console.error('QR encryption failed:', error);
        alert("Unable to encrypt QR data. Please try again.");
        return;
    }

    const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=114x114&data=${encodeURIComponent(encryptedQrData)}`;

    // Show only selected type pill
    const activeType = typeSelect.toUpperCase();
    const pillsHTML = `<span class="t-pill on">${activeType}</span>`;

    // Barcode pattern
    const BC = [2,1,1,2,3,1,1,2,2,1,3,1,1,2,2,1,1,3,3,1,1,2,2,1,3,2,1,1,2,2,1,1,3,2,2,1,1,2,1,1,3,2,2,1,1];
    const barsHTML = BC.map((w, i) => i % 2 === 0
        ? `<div style="display:inline-block;width:${w*2}px;height:24px;background:#000;"></div>`
        : `<div style="display:inline-block;width:${w*2}px;height:24px;"></div>`
    ).join('');

    const ticketHTML = `
<style>
@import url('https://fonts.googleapis.com/css2?family=Special+Elite&display=swap');
.ticket-wrap *{box-sizing:border-box;margin:0;padding:0;}
.ticket-wrap{display:flex;justify-content:center;padding:20px 8px;}
.t-ticket{width:680px;background:#fff;border:2px solid #111;border-radius:8px;display:flex;overflow:hidden;position:relative;}
.t-perf{position:absolute;top:0;bottom:0;border-left:1.5px dashed #555;z-index:3;}
.t-hole{position:absolute;width:13px;height:13px;border-radius:50%;background:#fff;border:1.5px solid #333;z-index:4;}
.t-left{width:170px;flex-shrink:0;background:#fff;display:flex;flex-direction:column;align-items:center;padding:9px 8px;gap:6px;border-right:1.5px dashed #555;}
.t-route{width:100%;border:1px solid #333;border-radius:4px;padding:6px 8px;display:flex;align-items:center;justify-content:space-between;gap:3px;}
.t-pin-col{display:flex;flex-direction:column;align-items:center;gap:1px;}
.t-pin-shape{width:16px;height:16px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:1.5px solid #111;display:flex;align-items:center;justify-content:center;}
.t-pin-inner{width:6px;height:6px;border-radius:50%;background:#111;transform:rotate(45deg);}
.t-pin-lbl{font-size:8.4px;color:#333;letter-spacing:1px;font-family:'Special Elite','Courier New',monospace;margin-top:1px;}
.t-pin-val{font-size:10.8px;font-weight:bold;color:#000;font-family:'Special Elite','Courier New',monospace;}
.t-rdot{width:2.5px;height:2.5px;border-radius:50%;background:#555;}
.t-qr{width:100%;border:1px solid #333;border-radius:4px;display:flex;flex-direction:column;align-items:center;padding:6px 4px 5px;}
.t-qr-lbl{font-family:'Special Elite','Courier New',monospace;font-size:8.4px;color:#333;letter-spacing:2px;margin-bottom:3px;}
.t-fare{width:100%;border:1.5px solid #111;border-radius:4px;padding:6px 9px;display:flex;align-items:center;justify-content:space-between;}
.t-fare-lbl{font-size:8.4px;color:#444;letter-spacing:2px;font-family:'Special Elite','Courier New',monospace;}
.t-fare-val{font-size:24px;font-weight:bold;color:#000;font-family:'Special Elite','Courier New',monospace;line-height:1;}
.t-fare-mode{font-size:8.4px;color:#000;letter-spacing:1px;font-family:'Special Elite','Courier New',monospace;border:1px solid #333;display:inline-block;border-radius:8px;padding:1px 6px;margin-top:3px;}
.t-stamp{width:38px;height:38px;border-radius:50%;border:1.5px dashed #333;display:flex;align-items:center;justify-content:center;transform:rotate(-12deg);}
.t-stamp-txt{font-size:8.4px;color:#333;font-family:'Special Elite','Courier New',monospace;font-weight:bold;text-align:center;line-height:1.3;}
.t-main{flex:1;display:flex;flex-direction:column;overflow:hidden;}
.t-header{border-bottom:1.5px solid #111;padding:6px 15px;display:flex;align-items:center;justify-content:space-between;background:#fff;}
.t-title{font-family:'Special Elite','Courier New',monospace;font-size:21.6px;letter-spacing:8px;color:#000;font-weight:bold;}
.t-tid{border:1px solid #333;border-radius:3px;padding:2px 8px;font-family:'Special Elite','Courier New',monospace;font-size:10.8px;color:#222;letter-spacing:1px;}
.t-info-top{background:#fff;padding:8px 15px 6px;display:grid;grid-template-columns:1fr 1fr;gap:6px 16px;border-bottom:1px solid #333;}
.t-info-dark{background:#fff;padding:8px 15px 8px;display:grid;grid-template-columns:1fr 1fr;gap:6px 16px;flex:1;border-bottom:1px solid #333;}
.t-row{display:flex;align-items:center;gap:6px;}
.t-icon{width:19px;height:19px;flex-shrink:0;display:flex;align-items:center;justify-content:center;}
.t-lbl{font-size:9.6px;color:#555;letter-spacing:1.2px;font-family:'Special Elite','Courier New',monospace;}
.t-val{font-size:13.2px;font-weight:bold;color:#000;font-family:'Special Elite','Courier New',monospace;}
.t-pills{display:flex;gap:3px;margin-top:2px;flex-wrap:wrap;}
.t-pill{padding:2px 7px;border-radius:10px;font-size:9.6px;font-family:'Special Elite','Courier New',monospace;font-weight:bold;border:1px solid #333;color:#000;background:#fff;}
.t-pill.on{background:#000;color:#fff;border-color:#000;}
.t-bottom{border-top:1px solid #333;padding:6px 15px 6px;display:flex;align-items:center;justify-content:space-between;background:#fff;gap:8px;}
.t-bcwrap{display:flex;flex-direction:column;align-items:center;gap:2px;flex:1;}
.t-hj{font-family:'Special Elite','Courier New',monospace;font-size:15.6px;font-weight:bold;color:#000;letter-spacing:1px;white-space:nowrap;flex-shrink:0;}
</style>

<div class="ticket-wrap">
<div class="t-ticket">

  <div class="t-perf" style="left:170px;"></div>
  <div class="t-hole" style="left:163px;top:14px;"></div>
  <div class="t-hole" style="left:163px;top:50%;margin-top:-6px;"></div>
  <div class="t-hole" style="left:163px;bottom:14px;"></div>

  <!-- LEFT COLUMN -->
  <div class="t-left">
    <svg width="154px" height="80px" viewBox="0 0 141 74" fill="none">
      <rect x="1" y="62" width="139" height="10" rx="2" fill="none" stroke="#333" stroke-width="0.8"/>
      <line x1="10" y1="67" x2="26" y2="67" stroke="#333" stroke-width="1" stroke-dasharray="6,3"/>
      <line x1="44" y1="67" x2="60" y2="67" stroke="#333" stroke-width="1" stroke-dasharray="6,3"/>
      <line x1="78" y1="67" x2="94" y2="67" stroke="#333" stroke-width="1" stroke-dasharray="6,3"/>
      <line x1="112" y1="67" x2="128" y2="67" stroke="#333" stroke-width="1" stroke-dasharray="6,3"/>
      <rect x="5" y="16" width="126" height="44" rx="6" fill="#fff" stroke="#111" stroke-width="1.5"/>
      <rect x="9" y="11" width="118" height="9" rx="4" fill="#fff" stroke="#111" stroke-width="1"/>
      <rect x="18" y="3" width="96" height="10" rx="3" fill="#fff" stroke="#111" stroke-width="1"/>
      <text x="66" y="11" text-anchor="middle" font-family="'Special Elite','Courier New',monospace" font-size="6" fill="#000" font-weight="bold">STATE ROADWAYS</text>
      <rect x="10" y="18" width="19" height="12" rx="2" fill="#fff" stroke="#333" stroke-width="1"/>
      <rect x="33" y="18" width="19" height="12" rx="2" fill="#fff" stroke="#333" stroke-width="1"/>
      <rect x="56" y="18" width="19" height="12" rx="2" fill="#fff" stroke="#333" stroke-width="1"/>
      <rect x="79" y="18" width="19" height="12" rx="2" fill="#fff" stroke="#333" stroke-width="1"/>
      <rect x="102" y="18" width="17" height="12" rx="2" fill="#fff" stroke="#333" stroke-width="1"/>
      <line x1="19.5" y1="18" x2="19.5" y2="30" stroke="#aaa" stroke-width="0.5"/>
      <line x1="42.5" y1="18" x2="42.5" y2="30" stroke="#aaa" stroke-width="0.5"/>
      <line x1="65.5" y1="18" x2="65.5" y2="30" stroke="#aaa" stroke-width="0.5"/>
      <line x1="88.5" y1="18" x2="88.5" y2="30" stroke="#aaa" stroke-width="0.5"/>
      <rect x="84" y="33" width="15" height="22" rx="1.5" fill="#fff" stroke="#333" stroke-width="1"/>
      <line x1="91.5" y1="35" x2="91.5" y2="53" stroke="#aaa" stroke-width="0.7"/>
      <circle cx="88" cy="44" r="1.2" fill="#333"/>
      <rect x="11" y="34" width="8" height="9" rx="1.5" fill="#fff" stroke="#555" stroke-width="0.8"/>
      <rect x="22" y="34" width="8" height="9" rx="1.5" fill="#fff" stroke="#555" stroke-width="0.8"/>
      <rect x="35" y="34" width="8" height="9" rx="1.5" fill="#fff" stroke="#555" stroke-width="0.8"/>
      <rect x="46" y="34" width="8" height="9" rx="1.5" fill="#fff" stroke="#555" stroke-width="0.8"/>
      <rect x="59" y="34" width="8" height="9" rx="1.5" fill="#fff" stroke="#555" stroke-width="0.8"/>
      <rect x="70" y="34" width="8" height="9" rx="1.5" fill="#fff" stroke="#555" stroke-width="0.8"/>
      <rect x="5" y="54" width="126" height="7" rx="1.5" fill="#fff" stroke="#333" stroke-width="1"/>
      <rect x="124" y="24" width="7" height="5" rx="1" fill="#fff" stroke="#333" stroke-width="0.8"/>
      <rect x="124" y="32" width="7" height="4" rx="1" fill="#fff" stroke="#333" stroke-width="0.8"/>
      <circle cx="28" cy="62" r="8" fill="#fff" stroke="#111" stroke-width="1.5"/>
      <circle cx="28" cy="62" r="4.5" fill="#fff" stroke="#555" stroke-width="0.8"/>
      <circle cx="28" cy="62" r="1.5" fill="#333"/>
      <circle cx="108" cy="62" r="8" fill="#fff" stroke="#111" stroke-width="1.5"/>
      <circle cx="108" cy="62" r="4.5" fill="#fff" stroke="#555" stroke-width="0.8"/>
      <circle cx="108" cy="62" r="1.5" fill="#333"/>
      <rect x="46" y="55" width="28" height="6" rx="1" fill="#fff" stroke="#555" stroke-width="0.7"/>
      <text x="60" y="60" text-anchor="middle" font-family="'Special Elite','Courier New',monospace" font-size="4" fill="#000">${busNumber}</text>
    </svg>

    <div class="t-route">
      <div class="t-pin-col">
        <div class="t-pin-shape"><div class="t-pin-inner"></div></div>
        <div class="t-pin-lbl">FROM</div>
        <div class="t-pin-val">${fromLoc.substring(0,8).toUpperCase()}</div>
      </div>
      <div style="display:flex;flex-direction:column;align-items:center;gap:2px;flex:1;">
        <div class="t-rdot"></div><div class="t-rdot"></div><div class="t-rdot"></div>
        <div style="font-size:11px;color:#333;line-height:1;">&#9658;</div>
      </div>
      <div class="t-pin-col">
        <div class="t-pin-shape" style="border-radius:50%;"><div class="t-pin-inner"></div></div>
        <div class="t-pin-lbl">TO</div>
        <div class="t-pin-val">${toLoc.substring(0,8).toUpperCase()}</div>
      </div>
    </div>

    <div class="t-qr">
      <div class="t-qr-lbl">SCAN QR CODE</div>
      <img src="${qrImageUrl}" alt="Ticket QR" width="114" height="114" style="display:block;border:1px solid #111;">
    </div>

    <div class="t-fare">
      <div>
        <div class="t-fare-lbl">FARE AMOUNT</div>
        <div class="t-fare-val">&#8377;${totalPrice}</div>
        <div class="t-fare-mode">${paymentMode.toUpperCase()}</div>
      </div>
      <div class="t-stamp">
        <div class="t-stamp-txt">VALID<br>&#10003;</div>
      </div>
    </div>
  </div>

  <!-- RIGHT MAIN AREA -->
  <div class="t-main">
    <div class="t-header">
      <div style="display:flex;align-items:center;gap:9px;">
        <svg width="24" height="17" viewBox="0 0 22 16" fill="none">
          <rect x="1" y="1" width="20" height="11" rx="2.5" fill="#fff" stroke="#111" stroke-width="1.2"/>
          <rect x="3" y="2.5" width="4" height="4" rx="0.8" fill="#fff" stroke="#333" stroke-width="0.8"/>
          <rect x="9" y="2.5" width="4" height="4" rx="0.8" fill="#fff" stroke="#333" stroke-width="0.8"/>
          <rect x="15" y="2.5" width="4" height="4" rx="0.8" fill="#fff" stroke="#333" stroke-width="0.8"/>
          <circle cx="5.5" cy="14.5" r="2.5" fill="#fff" stroke="#111" stroke-width="1.2"/>
          <circle cx="16.5" cy="14.5" r="2.5" fill="#fff" stroke="#111" stroke-width="1.2"/>
        </svg>
        <span class="t-title">TICKET</span>
      </div>
      <div class="t-tid">${ticketId}</div>
    </div>

    <div class="t-info-top">
      <div class="t-row">
        <div class="t-icon">
          <svg width="18" height="14" viewBox="0 0 16 12" fill="none">
            <rect x="1" y="1" width="14" height="10" rx="2" fill="#fff" stroke="#333" stroke-width="1"/>
            <rect x="3" y="2.5" width="3" height="4" rx="0.5" fill="#fff" stroke="#555" stroke-width="0.7"/>
            <rect x="7" y="2.5" width="3" height="4" rx="0.5" fill="#fff" stroke="#555" stroke-width="0.7"/>
            <rect x="11" y="2.5" width="2.5" height="4" rx="0.5" fill="#fff" stroke="#555" stroke-width="0.7"/>
          </svg>
        </div>
        <div><div class="t-lbl">BUS NAME</div><div class="t-val">${busName.toUpperCase()}</div></div>
      </div>
      <div class="t-row">
        <div class="t-icon">
          <svg width="17" height="17" viewBox="0 0 14 14" fill="none">
            <rect x="1" y="2" width="12" height="11" rx="1.5" fill="#fff" stroke="#333" stroke-width="1"/>
            <line x1="4" y1="1" x2="4" y2="4" stroke="#333" stroke-width="1.2" stroke-linecap="round"/>
            <line x1="10" y1="1" x2="10" y2="4" stroke="#333" stroke-width="1.2" stroke-linecap="round"/>
            <line x1="1" y1="5.5" x2="13" y2="5.5" stroke="#333" stroke-width="0.8"/>
            <rect x="3" y="7.5" width="2" height="2" rx="0.3" fill="#333"/>
            <rect x="6.5" y="7.5" width="2" height="2" rx="0.3" fill="#333"/>
            <rect x="10" y="7.5" width="2" height="2" rx="0.3" fill="#aaa"/>
          </svg>
        </div>
        <div><div class="t-lbl">DATE</div><div class="t-val">${dateStr}</div></div>
      </div>
      <div class="t-row">
        <div class="t-icon">
          <svg width="17" height="17" viewBox="0 0 14 14" fill="none">
            <circle cx="7" cy="7" r="6" fill="#fff" stroke="#333" stroke-width="1"/>
            <line x1="7" y1="3.5" x2="7" y2="7" stroke="#111" stroke-width="1.2" stroke-linecap="round"/>
            <line x1="7" y1="7" x2="10" y2="8.8" stroke="#555" stroke-width="1" stroke-linecap="round"/>
            <circle cx="7" cy="7" r="1" fill="#111"/>
          </svg>
        </div>
        <div><div class="t-lbl">TIME</div><div class="t-val">${timeStr}</div></div>
      </div>
      <div class="t-row">
        <div class="t-icon">
          <svg width="19" height="15" viewBox="0 0 16 13" fill="none">
            <path d="M1,2.5 L9.5,2.5 L14,6.5 L9.5,10.5 L1,10.5 Z" fill="#fff" stroke="#333" stroke-width="1"/>
            <circle cx="4.5" cy="6.5" r="1.8" fill="#fff" stroke="#555" stroke-width="0.8"/>
            <circle cx="4.5" cy="6.5" r="0.7" fill="#333"/>
          </svg>
        </div>
        <div><div class="t-lbl">BUS NO.</div><div class="t-val">${busNumber}</div></div>
      </div>
    </div>

    <div style="border-bottom:1px dashed #888;margin:0 15px;"></div>

    <div class="t-info-dark">
      <div class="t-row">
        <div class="t-icon">
          <svg width="19" height="19" viewBox="0 0 16 16" fill="none">
            <circle cx="8" cy="5.5" r="3.2" fill="#fff" stroke="#333" stroke-width="1"/>
            <path d="M2,15 Q2,10.5 8,10.5 Q14,10.5 14,15" fill="#fff" stroke="#333" stroke-width="1"/>
          </svg>
        </div>
        <div><div class="t-lbl">PASSENGER</div><div class="t-val">${passengerName.toUpperCase()}</div></div>
      </div>
      <div class="t-row">
        <div class="t-icon">
          <svg width="19" height="19" viewBox="0 0 16 16" fill="none">
            <rect x="3" y="2" width="10" height="8" rx="2" fill="#fff" stroke="#333" stroke-width="1"/>
            <rect x="2" y="8.5" width="12" height="3" rx="1" fill="#fff" stroke="#333" stroke-width="0.8"/>
            <rect x="4" y="11.5" width="2.5" height="3" rx="0.5" fill="#fff" stroke="#555" stroke-width="0.7"/>
            <rect x="9.5" y="11.5" width="2.5" height="3" rx="0.5" fill="#fff" stroke="#555" stroke-width="0.7"/>
          </svg>
        </div>
        <div><div class="t-lbl">SEAT</div><div class="t-val">${seatNo.toUpperCase()}</div></div>
      </div>
      <div class="t-row" style="align-items:flex-start;">
        <div class="t-icon" style="margin-top:2px;">
          <svg width="19" height="19" viewBox="0 0 16 16" fill="none">
            <path d="M8,1.5 L9.6,5.8 L14.5,5.8 L10.5,8.6 L12,13 L8,10.2 L4,13 L5.5,8.6 L1.5,5.8 L6.4,5.8 Z" fill="#fff" stroke="#333" stroke-width="1"/>
          </svg>
        </div>
        <div>
          <div class="t-lbl">TYPE</div>
          <div class="t-pills">${pillsHTML}</div>
        </div>
      </div>
      <div class="t-row" style="align-items:flex-start;">
        <div class="t-icon" style="margin-top:2px;">
          <svg width="19" height="19" viewBox="0 0 16 16" fill="none">
            <circle cx="5.5" cy="5" r="2.8" fill="#fff" stroke="#333" stroke-width="1"/>
            <circle cx="5.5" cy="5" r="1" fill="#333"/>
            <circle cx="11" cy="11" r="2.8" fill="#fff" stroke="#333" stroke-width="1"/>
            <circle cx="11" cy="11" r="1" fill="#333"/>
            <line x1="7.5" y1="6.5" x2="9" y2="9.5" stroke="#555" stroke-width="0.8" stroke-dasharray="1.5,1"/>
          </svg>
        </div>
        <div><div class="t-lbl">ROUTE</div><div class="t-val" style="font-size:12px;">${fromLoc.toUpperCase()} &#10142; ${toLoc.toUpperCase()}</div></div>
      </div>
    </div>

    <div class="t-bottom">
      <div class="t-bcwrap">
        <div style="display:flex;gap:0px;align-items:flex-end;">${barsHTML}</div>
      </div>
      <div class="t-hj">HAPPY JOURNEY !</div>
    </div>
  </div>

</div>
</div>`;

    document.getElementById('ticketContainer').innerHTML = ticketHTML;
    document.getElementById('ticketModal').style.display = 'block';
    document.body.style.overflow = 'hidden';
}

function closeTicketPreview() {
    document.getElementById('ticketModal').style.display = 'none';
    document.body.style.overflow = '';
}

function printTicket() {
    const ticketContent = document.getElementById('ticketContainer').innerHTML;
    const printWin = window.open('', '_blank', 'width=800,height=600');
    printWin.document.write(`
        <!DOCTYPE html><html><head>
        <title>Bus Ticket</title>
        <style>
          * { margin:0; padding:0; box-sizing:border-box; }
          body { background: white; }
          @media print { body { margin: 0; } }
        </style>
        </head><body>${ticketContent}</body></html>`);
    printWin.document.close();
    printWin.focus();
    setTimeout(() => { printWin.print(); }, 500);
}
