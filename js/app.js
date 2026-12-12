// ---------------------------------------------------------------------------
// CONFIGURATION
// ---------------------------------------------------------------------------
const REFEREE_URL = "https://mcp.cryptovault.co.uk";

// Safe HTML escaping — use for any server-supplied value injected into innerHTML
function esc(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// FILE ATTACHMENT STATE
// ---------------------------------------------------------------------------
let buyerFiles  = [];
let workerFiles = [];

const MAX_FILE_SIZE_MB    = 15;
const MAX_TOTAL_SIZE_MB   = 50;
const ACCEPTED_MIME_TYPES = {
    "application/pdf": "pdf",
    "image/jpeg":      "image",
    "image/png":       "image",
    "image/gif":       "image",
    "image/webp":      "image",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "text/plain":      "text",
    "text/markdown":   "text",
};

// ---------------------------------------------------------------------------
// FILE READING HELPERS
// ---------------------------------------------------------------------------
async function processFile(file, targetArray, targetTextareaId, labelPrefix) {
    if (file.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
        alert(`"${file.name}" is too large. Maximum file size is ${MAX_FILE_SIZE_MB} MB.`);
        return;
    }
    const mime = file.type || guessMime(file.name);
    if (!ACCEPTED_MIME_TYPES[mime]) {
        alert(`"${file.name}" is not a supported file type.`);
        return;
    }
    if (targetArray.find(f => f.filename === file.name)) {
        alert(`"${file.name}" has already been added.`);
        return;
    }
    const currentTotal = targetArray.reduce((sum, f) => sum + (f.size || 0), 0);
    if (currentTotal + file.size > MAX_TOTAL_SIZE_MB * 1024 * 1024) {
        alert(`Adding "${file.name}" would exceed the ${MAX_TOTAL_SIZE_MB} MB total limit.`);
        return;
    }
    return new Promise((resolve) => {
        const reader = new FileReader();
        if (mime === "application/pdf" || mime.startsWith("image/")) {
            reader.onload = (e) => {
                const base64 = e.target.result.split(",")[1];
                targetArray.push({ filename: file.name, mime_type: mime, data: base64, size: file.size });
                resolve();
            };
            reader.readAsDataURL(file);
        } else {
            reader.onload = (e) => {
                const text     = e.target.result;
                const textarea = document.getElementById(targetTextareaId);
                if (textarea) {
                    const existing = textarea.value.trim();
                    textarea.value = existing
                        ? `${existing}\n\n--- ${labelPrefix}: ${file.name} ---\n${text}`
                        : `--- ${labelPrefix}: ${file.name} ---\n${text}`;
                }
                targetArray.push({ filename: file.name, mime_type: mime, data: null, size: file.size, text_extracted: true });
                resolve();
            };
            reader.readAsText(file);
        }
    });
}

function guessMime(filename) {
    const ext = filename.split(".").pop().toLowerCase();
    const map = {
        pdf:  "application/pdf",
        jpg:  "image/jpeg", jpeg: "image/jpeg",
        png:  "image/png",  gif: "image/gif",
        webp: "image/webp",
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        txt:  "text/plain", md: "text/markdown",
    };
    return map[ext] || "application/octet-stream";
}

function formatBytes(bytes) {
    if (bytes < 1024)         return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderFileList(files, listId) {
    const el = document.getElementById(listId);
    if (!el) return;
    if (files.length === 0) { el.innerHTML = ""; return; }
    el.innerHTML = files.map((f, i) => `
        <div class="file-chip">
            <i data-lucide="${f.mime_type?.startsWith("image/") ? "image" : f.mime_type === "application/pdf" ? "file-text" : "file"}"></i>
            <span class="file-name">${esc(f.filename)}</span>
            <span class="file-size">${formatBytes(f.size)}</span>
            ${f.text_extracted ? '<span class="file-extracted">text extracted</span>' : ""}
            <button class="file-remove" onclick="removeFile('${listId}', ${i})"><i data-lucide="x"></i></button>
        </div>
    `).join("");
    if (window.lucide) lucide.createIcons();
}

function removeFile(listId, index) {
    if (listId === "buyer-file-list")  { buyerFiles.splice(index, 1);  renderFileList(buyerFiles,  "buyer-file-list"); }
    if (listId === "worker-file-list") { workerFiles.splice(index, 1); renderFileList(workerFiles, "worker-file-list"); }
}

function initDropZone(zoneId, fileArray, fileListId, textareaId, labelPrefix) {
    const zone  = document.getElementById(zoneId);
    const input = zone?.querySelector("input[type=file]");
    if (!zone || !input) return;
    zone.addEventListener("dragover",  (e) => { e.preventDefault(); zone.classList.add("drag-over"); });
    zone.addEventListener("dragleave", ()  => zone.classList.remove("drag-over"));
    zone.addEventListener("drop", async (e) => {
        e.preventDefault(); zone.classList.remove("drag-over");
        for (const f of Array.from(e.dataTransfer.files)) await processFile(f, fileArray, textareaId, labelPrefix);
        renderFileList(fileArray, fileListId);
    });
    zone.addEventListener("click", (e) => {
        if (e.target.classList.contains("file-remove")) return;
        input.click();
    });
    input.addEventListener("change", async () => {
        for (const f of Array.from(input.files)) await processFile(f, fileArray, textareaId, labelPrefix);
        renderFileList(fileArray, fileListId);
        input.value = "";
    });
}

// ---------------------------------------------------------------------------
// SHARED STATE
// ---------------------------------------------------------------------------
let feePayloadUUID     = null;
let feePollingTimer    = null;
let buyerWalletAddress = null;
let dexQuoteData       = null;
// Stores the full evaluate response for fallback manual claim
let lastEvaluateResult = null;

// ---------------------------------------------------------------------------
// UTILITY
// ---------------------------------------------------------------------------
function showStatus(elementId, message, type = "info") {
    const el = document.getElementById(elementId);
    if (!el) return;
    const colors = { info: "#007BFF", success: "#34c759", error: "#ff3b30", warning: "#ff9500" };
    el.style.color   = colors[type] || colors.info;
    el.style.display = "block";
    el.textContent   = message;
}

function hideStatus(elementId) {
    const el = document.getElementById(elementId);
    if (el) el.style.display = "none";
}

function updateFeeDisplay() {
    const val     = parseFloat(document.getElementById("amt")?.value) || 0;
    const totalEl = document.getElementById("totalX");
    if (totalEl) totalEl.textContent = val.toFixed(2);
}

function setPaymentMode(mode) {
    const manualSection  = document.getElementById("manual-hash-section");
    const autoSection    = document.getElementById("auto-pay-section");
    const autoPayBottom  = document.getElementById("auto-pay-bottom");
    const btnAuto        = document.getElementById("btn-auto");
    const btnManual      = document.getElementById("btn-manual");
    if (!manualSection) return;
    if (mode === "manual") {
        manualSection.style.display = "block";
        autoSection && (autoSection.style.display = "none");
        autoPayBottom && (autoPayBottom.style.display = "none");
        btnManual?.classList.add("active");
        btnAuto?.classList.remove("active");
    } else {
        manualSection.style.display = "none";
        autoSection && (autoSection.style.display = "block");
        autoPayBottom && (autoPayBottom.style.display = "block");
        btnAuto?.classList.add("active");
        btnManual?.classList.remove("active");
    }
}

function setSellerMode(mode) {
    const apiSection = document.getElementById("seller-api-section");
    const uiSection  = document.getElementById("seller-ui-section");
    const btnUi      = document.getElementById("btn-seller-ui");
    const btnApi     = document.getElementById("btn-seller-api");
    if (!apiSection) return;
    if (mode === "api") {
        apiSection.style.display = "block";
        uiSection && (uiSection.style.display = "none");
        btnApi?.classList.add("active");
        btnUi?.classList.remove("active");
    } else {
        apiSection.style.display = "none";
        uiSection && (uiSection.style.display = "block");
        btnUi?.classList.add("active");
        btnApi?.classList.remove("active");
    }
}

function generateReceiptCode() {
    const chars   = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const segment = (len) => Array.from(
        crypto.getRandomValues(new Uint8Array(len)),
        b => chars[b % chars.length]
    ).join("");
    return `AT-${segment(4)}-${segment(4)}`;
}

// ---------------------------------------------------------------------------
// SAFE FETCH
// ---------------------------------------------------------------------------
async function safeFetch(url, options = {}) {
    const res         = await fetch(url, { signal: AbortSignal.timeout(30000), ...options });
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
        const body = await res.text();
        throw new Error(`Server returned ${res.status} — expected JSON:\n${body.substring(0, 200)}`);
    }
    return res;
}

// Pre-warm Render on page load so the server is awake before the user acts
fetch(`${REFEREE_URL}/health`).catch(() => {});

// ---------------------------------------------------------------------------
// CURRENCY HELPERS
// ---------------------------------------------------------------------------
function getBuyerCurrency() {
    return document.getElementById("buyer-currency")?.value || "RLUSD";
}

function onBuyerCurrencyChange() {
    const currency = getBuyerCurrency();
    const amtLabel = document.getElementById("amt-currency-label");
    const amtInput = document.getElementById("amt");
    const equiv    = document.getElementById("usd-equiv");
    const trustNote = document.getElementById("amt-trustline-note");

    if (currency === "RLUSD") {
        if (amtLabel)   amtLabel.textContent    = "RLUSD";
        if (amtInput)   amtInput.placeholder    = "e.g. 500.00";
        if (equiv)      equiv.textContent        = "RLUSD is pegged 1:1 to USD — $1 per RLUSD";
        if (trustNote)  trustNote.style.display  = "inline";
    } else {
        if (amtLabel)   amtLabel.textContent    = "XRP";
        if (amtInput)   amtInput.placeholder    = "e.g. 10";
        if (trustNote)  trustNote.style.display  = "none";
        updateUsdEquiv();
    }
    updateFeeDisplay();
}

// ---------------------------------------------------------------------------
// DOM READY
// ---------------------------------------------------------------------------
window.addEventListener("DOMContentLoaded", () => {
    initDropZone("buyer-drop-zone",  buyerFiles,  "buyer-file-list",  "job-description", "Buyer Spec");
    initDropZone("worker-drop-zone", workerFiles, "worker-file-list", "work-proof",       "Proof");

    const amtField = document.getElementById("amt");
    if (amtField) amtField.addEventListener("input", () => { updateFeeDisplay(); updateUsdEquiv(); });

    setPaymentMode("auto");
    setSellerMode("ui");
    onBuyerCurrencyChange(); // initialise label/placeholder for default RLUSD

    // Tooltips — attach directly to each icon (event delegation unreliable inside <button>).
    const _gt = document.getElementById("global-tooltip");
    function _showTip(icon) {
        if (!_gt) return;
        const box = icon.closest(".tooltip-wrap")?.querySelector(".tooltip-box");
        if (!box) return;
        _gt.innerHTML = box.innerHTML;
        const r = icon.getBoundingClientRect();
        let left = r.left + r.width / 2 - 20;
        left = Math.max(8, Math.min(left, window.innerWidth - 268));
        _gt.style.left      = left + "px";
        _gt.style.top       = (r.top - 10) + "px";
        _gt.style.transform = "translateY(-100%)";
        _gt.style.display   = "block";
    }
    function _hideTip() { if (_gt) _gt.style.display = "none"; }
    document.querySelectorAll(".tooltip-icon").forEach(icon => {
        icon.addEventListener("mouseenter", e => { e.stopPropagation(); _showTip(icon); });
        icon.addEventListener("mouseleave", () => _hideTip());
        icon.addEventListener("click", e => { e.stopPropagation(); e.preventDefault(); });
    });
});

// ---------------------------------------------------------------------------
// XRP/USD price
// ---------------------------------------------------------------------------
let xrpPriceUsd = null, xrpPriceGbp = null;

async function fetchXrpPrice() {
    try {
        const res  = await fetch(`${REFEREE_URL}/xrp/price`);
        const data = await res.json();
        xrpPriceUsd = data.usd;
        xrpPriceGbp = data.gbp;
        // Refresh any displayed XRP amounts once price is known
        updateUsdEquiv();
    } catch(e) { console.warn("XRP price fetch failed", e); }
}

function updateUsdEquiv() {
    const el  = document.getElementById("usd-equiv");
    const amt = parseFloat(document.getElementById("amt")?.value);

    // Amount field beneath escrow amount input
    if (el) {
        if (getBuyerCurrency() === "RLUSD") {
            el.textContent = "RLUSD is pegged 1:1 to USD — $1 per RLUSD";
        } else if (amt && !isNaN(amt) && xrpPriceUsd) {
            const usd = (amt * xrpPriceUsd).toFixed(2);
            const gbp = xrpPriceGbp ? ` · £${(amt * xrpPriceGbp).toFixed(2)} GBP` : "";
            el.textContent = `≈ $${usd} USD${gbp}`;
        } else if (amt && !isNaN(amt)) {
            el.textContent = "Fetching live XRP price…";
        } else {
            el.textContent = "";
        }
    }

    // Fee spans — update whenever this runs if price is available
    if (xrpPriceUsd) {
        const feeUsd     = getCreationFeeUsd();
        const feeXrp     = (feeUsd / xrpPriceUsd).toFixed(4);
        const feeEquiv   = document.getElementById("fee-usd-equiv");
        const feeBtn     = document.getElementById("fee-btn-usd");
        const compareFee = document.getElementById("compare-fee-usd");
        if (feeEquiv)   feeEquiv.textContent  = `(≈ ${feeXrp} XRP at current price)`;
        if (feeBtn)     feeBtn.textContent     = `≈ ${feeXrp} XRP`;
        if (compareFee) compareFee.textContent = `≈ ${feeXrp} XRP at current price`;
    }
}

fetchXrpPrice();

function getResolvedRecipient() {
    return document.getElementById("recipient")?.value.trim() || "";
}

// ---------------------------------------------------------------------------
// STEP 1A — PAY PROTOCOL FEE
// ---------------------------------------------------------------------------
async function payFee() {
    const btn = document.getElementById("pay-fee-btn");
    if (btn) btn.disabled = true;
    showStatus("fee-status", "⏳ Connecting to server...", "info");

    // Retry up to 3 times with backoff — handles Render free-tier cold start
    let res, lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
            showStatus("fee-status", `⏳ Server warming up, retrying… (${attempt}/2)`, "info");
            await new Promise(r => setTimeout(r, 8000));
        }
        try {
            const feeUsd = getCreationFeeUsd();
            const feeXrpOverride = xrpPriceUsd ? +(feeUsd / xrpPriceUsd).toFixed(6) : null;
            res = await safeFetch(`${REFEREE_URL}/xumm/fee-payload`, {
                method:  "POST",
                headers: { "Content-Type": "application/json" },
                body:    JSON.stringify(feeXrpOverride ? { amount_xrp: feeXrpOverride } : {}),
            });
            lastErr = null;
            break;
        } catch (err) {
            lastErr = err;
        }
    }

    if (lastErr) {
        showStatus("fee-status", "❌ Could not reach the server. Please wait 30 seconds and try again.", "error");
        if (btn) btn.disabled = false;
        return;
    }

    try {
        const data = await res.json();
        if (data.detail) throw new Error(data.detail);
        if (!data.nextUrl) throw new Error("Xaman did not return a sign URL. Check XUMM API credentials are set on the server.");
        feePayloadUUID = data.uuid;
        window.open(data.nextUrl, "_blank");
        const xrpLabel = data.amount_xrp ? ` (${data.amount_xrp} XRP)` : "";
        const feeDisplay = `$${getCreationFeeUsd().toFixed(2)}`;
        showStatus("fee-status", `Xaman opened — sign the ${feeDisplay}${xrpLabel} fee payment, then return here.`, "info");
        feePollingTimer = setInterval(pollFeePayment, 3000);
    } catch (err) {
        showStatus("fee-status", `❌ Error: ${err.message}`, "error");
        if (btn) btn.disabled = false;
    }
}

async function pollFeePayment() {
    if (!feePayloadUUID) return;
    try {
        const res  = await safeFetch(`${REFEREE_URL}/xumm/payload/${feePayloadUUID}`);
        const data = await res.json();
        if (data.signed && data.tx_hash) {
            clearInterval(feePollingTimer);
            if (data.signer) buyerWalletAddress = data.signer;
            const hashField = document.getElementById("audit-fee-hash");
            if (hashField) hashField.value = data.tx_hash;
            showStatus("fee-status", `✅ Fee paid! Hash: ${data.tx_hash.substring(0, 16)}...`, "success");
            const payBtn  = document.getElementById("pay-fee-btn");
            const initBtn = document.getElementById("init-btn");
            if (payBtn)  payBtn.disabled  = false;
            if (initBtn) { initBtn.disabled = false; initBtn.style.opacity = ""; initBtn.style.cursor = ""; initBtn.title = ""; }
        }
    } catch (err) {
        console.warn("Fee poll error:", err);
    }
}

// ---------------------------------------------------------------------------
// STEP 1B — INITIALIZE VAULT
// ---------------------------------------------------------------------------
async function initVault() {
    const btn = document.getElementById("init-btn");

    const buyerName    = document.getElementById("buyer-name")?.value.trim();
    const buyerEmail   = document.getElementById("buyer-email")?.value.trim() || null;
    const workerEmail  = document.getElementById("worker-email-field")?.value.trim() || null;
    const projectLabel = document.getElementById("project-label")?.value.trim() || null;
    const taskDesc     = document.getElementById("job-description")?.value.trim();
    const recipient    = getResolvedRecipient();   // handles PayString → r-address resolution
    const amountVal    = document.getElementById("amt")?.value;
    const feeHash      = document.getElementById("audit-fee-hash")?.value.trim();
    const cancelHrs    = parseInt(document.getElementById("cancel-hours")?.value || "168");
    const currency     = getBuyerCurrency();

    if (!buyerName || !projectLabel || !taskDesc || !recipient || !amountVal) {
        showStatus("init-status", "❌ Please fill in all required fields.", "error");
        return;
    }
    if (!feeHash) {
        showStatus("init-status", `❌ Please pay the $${getCreationFeeUsd().toFixed(2)} fee first.`, "error");
        return;
    }
    // workerEmail is optional — agents use the receipt code directly; humans get an email if provided

    const releaseModeVal = document.getElementById('release-mode-select')?.value || '';
    if (releaseModeVal.startsWith('challenge_window_hrs:')) {
        const cwHrs = parseInt(releaseModeVal.split(':')[1]) || 1;
        if ((cwHrs + 1) > cancelHrs) {
            showStatus("init-status", "❌ The challenge window must end at least 1 hour before the escrow deadline.", "error");
            return;
        }
    }

    const receiptCode = generateReceiptCode();
    if (btn) btn.disabled = true;
    showStatus("init-status", "⏳ Verifying fee and creating vault...", "info");

    try {
        // Only send proof requirements for toggled-on types
        const nftIssuer   = _proofState.nft ? (document.getElementById("nft-issuer-field")?.value.trim() || null) : null;
        const nftMetaRaw  = _proofState.nft ? (document.getElementById("nft-metadata-field")?.value.trim() || null) : null;
        let nftMetadata = null;
        if (nftMetaRaw) {
            try { nftMetadata = JSON.parse(nftMetaRaw); } catch(e) { /* ignore invalid JSON */ }
        }
        // Signal to backend that NFT proof is required even without a specific issuer
        const requireNft  = _proofState.nft || null;

        const requiredDomain   = _proofState.domain ? (document.getElementById("required-domain-field")?.value.trim() || "ANY") : null;
        const requiredVcIssuer = _proofState.vc ? (document.getElementById("required-vc-issuer-field")?.value.trim() || null) : null;
        const requiredVcType   = _proofState.vc ? (document.getElementById("required-vc-type-field")?.value.trim() || null) : null;
        const proofPolicy      = document.getElementById("proof-policy-value")?.value || "ALL";
        const nftDvp           = document.getElementById("nft-dvp-toggle")?.checked || false;

        const body = {
            escrow_id:         receiptCode,
            fee_hash:          feeHash,
            project_label:     projectLabel,
            buyer_name:        buyerName,
            buyer_address:     buyerWalletAddress || "",
            buyer_email:       buyerEmail,
            worker_email:      workerEmail,
            task_description:  taskDesc,
            worker_address:    recipient,
            currency:          currency,
            cancel_after_hrs:  cancelHrs,
            buyer_attachments: buyerFiles.filter(f => f.data).map(f => ({
                filename: f.filename, mime_type: f.mime_type, data: f.data,
            })),
            spec_links: Array.from(document.querySelectorAll("#spec-links-container .spec-link-input"))
                .map(el => el.value.trim()).filter(Boolean),
            require_nft_proof:      requireNft || undefined,
            required_nft_issuer:    nftIssuer  || undefined,
            required_nft_metadata:  nftMetadata || undefined,
            required_domain:        requiredDomain    || undefined,
            required_vc_issuer_did: requiredVcIssuer  || undefined,
            required_vc_type:       requiredVcType     || undefined,
            proof_policy:           proofPolicy,
            nft_dvp:                nftDvp,
            require_ai_audit:       _aiAuditOn,
            require_consensus:      _requireConsensus || undefined,
            max_submissions:        _maxSubmissions !== 3 ? _maxSubmissions : undefined,
            release_mode:           (() => { const v = document.getElementById('release-mode-select')?.value; return (!v || v === 'auto') ? undefined : v; })(),
            invoice_requirements:   _invoiceModeOn ? {
                po_number:            document.getElementById("inv-po-number")?.value.trim() || null,
                supplier_name:        document.getElementById("inv-supplier-name")?.value.trim() || null,
                services_description: document.getElementById("inv-services")?.value.trim() || null,
                require_date:         document.getElementById("inv-date-req")?.value === "yes",
                require_line_items:   document.getElementById("inv-line-items")?.value === "yes",
            } : undefined,
        };

        if (currency === "RLUSD") {
            body.amount_rlusd = parseFloat(amountVal);
        } else {
            body.amount_xrp = parseFloat(amountVal);
        }

        const setupRes  = await safeFetch(`${REFEREE_URL}/escrow/generate`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        const setupData = await setupRes.json();

        if (!setupRes.ok) {
            const detail = setupData.detail || {};
            // 403 kyc_required — escrow value exceeds $3,000 limit for unverified wallets
            if (setupRes.status === 403 && (detail.error === "kyc_required" || setupData.error === "kyc_required")) {
                const msg = detail.message || "This escrow value exceeds the $3,000 limit for unverified wallets.";
                showStatus("init-status",
                    `⚠️ Identity verification required — ${msg} <a href="/kyc/" style="color:inherit;text-decoration:underline">Complete KYC →</a>`,
                    "error");
                return;
            }
            // 451 = Unavailable For Legal Reasons — hard cap exceeded even for KYC-verified wallets
            if (setupRes.status === 451) {
                showStatus("init-status",
                    "⚠️ Transaction limit reached — " + (typeof detail === "string" ? detail : "value exceeds the maximum permitted transaction size. Please contact hello@cryptovault.co.uk."),
                    "error");
                return;
            }
            throw new Error((typeof detail === "string" ? detail : detail.message) || "Backend rejected the request.");
        }

        const condition         = setupData.condition;
        const escrowAmount      = setupData.escrow_amount;   // ready for EscrowCreate
        const cancelAfterRipple = setupData.cancel_after_ripple;

        // Travel Rule warning ($1,000–$3,000 USD band)
        if (setupData.compliance_warning) {
            showStatus("init-status",
                "⚠️ Compliance notice: " + setupData.compliance_warning,
                "warning");
            await new Promise(r => setTimeout(r, 4000));  // give user time to read
        }

        let statusMsg = "✅ Vault created! Opening Xaman for EscrowCreate...";
        if (workerEmail && setupData.worker_email_sent) statusMsg += `\n📧 Receipt code sent to ${workerEmail}`;
        showStatus("init-status", statusMsg, "success");

        const escrowTx = {
            TransactionType: "EscrowCreate",
            Amount:          escrowAmount,
            Destination:     recipient,
            Condition:       condition.toUpperCase(),
        };
        if (cancelAfterRipple) escrowTx.CancelAfter = cancelAfterRipple;

        const xummRes  = await safeFetch(`${REFEREE_URL}/xumm/create-payload`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ txjson: escrowTx }),
        });
        const xummData = await xummRes.json();

        if (xummData.nextUrl) {
            window.open(xummData.nextUrl, "_blank");

            const sharePanel = document.getElementById("share-panel");
            const shareId    = document.getElementById("share-project-id");
            if (sharePanel && shareId) {
                shareId.textContent      = receiptCode;
                sharePanel.style.display = "block";
                if (window.lucide) lucide.createIcons();
            }

            showStatus(
                "init-status",
                `Vault created! Xaman opened — sign the EscrowCreate transaction.\n` +
                `Receipt Code: ${receiptCode}\n` +
                `Share this with your seller once signed.` +
                (workerEmail && setupData.worker_email_sent ? `\n📧 We've also emailed the receipt code to ${workerEmail}` : ""),
                "success"
            );

            pollEscrowCreate(xummData.uuid, receiptCode);
        } else {
            throw new Error("Xaman failed to return a sign URL.");
        }

    } catch (err) {
        showStatus("init-status", `❌ ${err.message}`, "error");
    } finally {
        if (btn) btn.disabled = false;
    }
}

// ---------------------------------------------------------------------------
// POLL XAMAN FOR ESCROW CREATE CONFIRMATION
// ---------------------------------------------------------------------------
let escrowCreateTimer = null;

async function pollEscrowCreate(uuid, receiptCode) {
    if (!uuid) return;
    escrowCreateTimer = setInterval(async () => {
        try {
            const res  = await safeFetch(`${REFEREE_URL}/xumm/payload/${uuid}`);
            const data = await res.json();
            if (data.signed && data.tx_hash) {
                clearInterval(escrowCreateTimer);
                await safeFetch(`${REFEREE_URL}/escrow/${encodeURIComponent(receiptCode)}/confirm`, {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ tx_hash: data.tx_hash }),
                });
                showStatus(
                    "init-status",
                    `✅ Escrow is live on XRPL!\nReceipt Code: ${receiptCode}\n` +
                    `Share this with your seller — they submit their work and payment is released automatically on PASS.`,
                    "success"
                );
            }
        } catch (err) { console.warn("EscrowCreate poll error:", err); }
    }, 3000);
}

// ---------------------------------------------------------------------------
// NFT DvP MODE TOGGLE
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// PROOF TYPE TOGGLES
// ---------------------------------------------------------------------------
const _proofState = { nft: false, domain: false, vc: false };
let _aiAuditOn = true;
let _requireConsensus = false;
let _maxSubmissions = 3;

function getCreationFeeUsd() {
    const extraSlots = Math.max(0, _maxSubmissions - 3);
    const base = _requireConsensus ? 0.25 : 0.10;
    return +(base + extraSlots * 0.05).toFixed(2);
}

function onMaxSubsChange() {
    _maxSubmissions = parseInt(document.getElementById("max-submissions-select")?.value || "3", 10);
    _syncAiAuditUI();
}

function onReleaseModeChange() {
    const v = document.getElementById('release-mode-select')?.value;
    const hint = document.getElementById('release-mode-hint');
    if (hint) hint.style.display = (!v || v === 'auto') ? 'none' : '';
    const emailHint = document.getElementById('buyer-email-challenge-hint');
    if (emailHint) {
        const isChallenge = v && v !== 'auto';
        const hasEmail = !!(document.getElementById('buyer-email')?.value.trim());
        emailHint.style.display = (isChallenge && !hasEmail) ? '' : 'none';
    }
}

function toggleProof(type) {
    _proofState[type] = !_proofState[type];
    const on = _proofState[type];

    const colourMap = { nft: "168,85,247", domain: "59,130,246", vc: "245,158,11" };
    const rgb = colourMap[type];
    const wrap   = document.getElementById(`pt-${type}-wrap`);
    const pill   = document.getElementById(`pt-${type}-pill`);
    const detail = document.getElementById(`pt-${type}-detail`);

    if (pill) {
        pill.textContent = on ? "ON" : "OFF";
        pill.classList.toggle("on", on);
    }
    if (wrap) wrap.style.borderColor = on ? `rgba(${rgb},.5)` : `rgba(${rgb},.2)`;
    if (detail) detail.style.display = on ? "block" : "none";

    // When NFT proof is first toggled on, initialise mode to "verify"
    if (type === "nft" && on) setNftMode("verify");

    const activeCount = Object.values(_proofState).filter(Boolean).length;

    // Show proof policy selector only when 2+ proof types are on
    const policyWrap = document.getElementById("proof-policy-wrap");
    if (policyWrap) policyWrap.style.display = activeCount >= 2 ? "block" : "none";

    // Reset AI audit to ON if all proof gates are turned off
    if (activeCount === 0 && !_aiAuditOn) {
        _aiAuditOn = true;
    }
    // Always re-sync UI so pill dimming reflects current proof gate state
    _syncAiAuditUI();
}

function toggleAiAudit() {
    const activeProofs = Object.values(_proofState).filter(Boolean).length;
    if (_aiAuditOn && activeProofs === 0) return; // cannot disable without a proof gate
    _aiAuditOn = !_aiAuditOn;
    if (!_aiAuditOn) _requireConsensus = false;
    _syncAiAuditUI();
}

function toggleConsensus() {
    _requireConsensus = !_requireConsensus;
    _syncAiAuditUI();
}

function _syncAiAuditUI() {
    const pill         = document.getElementById("ai-audit-pill");
    const warning      = document.getElementById("ai-audit-warning");
    const hint         = document.getElementById("ai-audit-hint");
    const consPill     = document.getElementById("consensus-pill");
    const consensusRow = document.getElementById("consensus-row");
    const feeBox       = document.querySelector(".fee-box");
    const feeBtn       = document.getElementById("pay-fee-btn");
    const activeProofs = Object.values(_proofState).filter(Boolean).length;

    // AI audit pill — dimmed when ON and no proof gates active (can't turn off without a gate)
    if (pill) {
        pill.textContent = _aiAuditOn ? "ON" : "OFF";
        const lockedOn = _aiAuditOn && activeProofs === 0;
        pill.disabled = lockedOn;
        pill.title = lockedOn ? "Enable a proof gate (NFT, domain, or credential) to turn off AI audit" : "";
        if (_aiAuditOn) {
            pill.style.borderColor = "rgba(34,197,94,.4)";
            pill.style.background  = "rgba(34,197,94,.12)";
            pill.style.color       = "#22c55e";
        } else {
            pill.style.borderColor = "rgba(255,255,255,.2)";
            pill.style.background  = "rgba(255,255,255,.06)";
            pill.style.color       = "var(--text-muted)";
        }
        pill.style.opacity = lockedOn ? "0.45" : "1";
    }
    if (warning) warning.style.display = _aiAuditOn ? "none" : "block";
    if (consensusRow) consensusRow.style.display = _aiAuditOn ? "flex" : "none";
    if (consPill) {
        consPill.textContent = _requireConsensus ? "ON" : "OFF";
        if (_requireConsensus) {
            consPill.style.borderColor = "rgba(168,85,247,.4)";
            consPill.style.background  = "rgba(168,85,247,.12)";
            consPill.style.color       = "#a855f7";
        } else {
            consPill.style.borderColor = "rgba(255,255,255,.2)";
            consPill.style.background  = "rgba(255,255,255,.06)";
            consPill.style.color       = "var(--text-muted)";
        }
    }
    if (hint) hint.textContent = _aiAuditOn
        ? (_requireConsensus ? "Gemini Flash + Pro both evaluate — $0.25 fee" : "Gemini Flash evaluates work against your job spec — $0.10 fee")
        : "Payment releases on proof gates alone";

    // Update fee display
    const feeUsd   = getCreationFeeUsd();
    const feeLabel = `$${feeUsd.toFixed(2)}`;
    const feeLabelEl = document.getElementById("fee-label-text");
    const feeLabelBtn = document.getElementById("fee-label-btn");
    if (feeLabelEl)  feeLabelEl.textContent  = feeLabel;
    if (feeLabelBtn) feeLabelBtn.textContent  = feeLabel;
    // Reflow XRP equivalent on the fee button
    if (xrpPriceUsd) {
        const feeXrp = (feeUsd / xrpPriceUsd).toFixed(4);
        const feeEquiv = document.getElementById("fee-usd-equiv");
        const feeBtnXrp = document.getElementById("fee-btn-usd");
        if (feeEquiv)   feeEquiv.textContent  = `(≈ ${feeXrp} XRP at current price)`;
        if (feeBtnXrp)  feeBtnXrp.textContent = `≈ ${feeXrp} XRP`;
    }
}

// nftMode: "verify" (proof only) or "transfer" (DvP)
let _nftMode = "verify";

function setNftMode(mode) {
    _nftMode = mode;
    const verifyLabel   = document.getElementById("nft-mode-verify-label");
    const transferLabel = document.getElementById("nft-mode-transfer-label");
    const checkbox      = document.getElementById("nft-dvp-toggle");

    const activeStyle   = "border:1.5px solid rgba(168,85,247,.5);background:rgba(168,85,247,.1);";
    const inactiveStyle = "border:1.5px solid rgba(255,255,255,.1);background:rgba(255,255,255,.04);";

    const baseStyle = "display:flex;align-items:flex-start;gap:9px;padding:.55rem .7rem;border-radius:8px;cursor:pointer;";
    if (verifyLabel)   verifyLabel.style.cssText   = baseStyle + (mode === "verify"   ? activeStyle : inactiveStyle);
    if (transferLabel) transferLabel.style.cssText = baseStyle + (mode === "transfer" ? activeStyle : inactiveStyle);

    // Drive the hidden checkbox that initVault reads for nft_dvp
    if (checkbox) checkbox.checked = (mode === "transfer");
}

function toggleNftDvpMode() {} // no-op — kept for any lingering references

function setProofPolicy(value) {
    document.getElementById("proof-policy-value").value = value;
    const allBtn = document.getElementById("policy-all-btn");
    const anyBtn = document.getElementById("policy-any-btn");
    if (value === "ALL") {
        allBtn.style.background   = "rgba(99,102,241,.18)";
        allBtn.style.color        = "#818cf8";
        allBtn.style.borderColor  = "rgba(99,102,241,.5)";
        anyBtn.style.background   = "rgba(255,255,255,.04)";
        anyBtn.style.color        = "var(--text-muted)";
        anyBtn.style.borderColor  = "rgba(255,255,255,.12)";
    } else {
        anyBtn.style.background   = "rgba(99,102,241,.18)";
        anyBtn.style.color        = "#818cf8";
        anyBtn.style.borderColor  = "rgba(99,102,241,.5)";
        allBtn.style.background   = "rgba(255,255,255,.04)";
        allBtn.style.color        = "var(--text-muted)";
        allBtn.style.borderColor  = "rgba(255,255,255,.12)";
    }
}

// ---------------------------------------------------------------------------
// NFT DvP — SELLER REGISTERS OFFER + BUYER ACCEPTANCE POLLING
// ---------------------------------------------------------------------------
let _nftDvpPollTimer = null;

async function registerNftOffer(escrowId) {
    const nftTokenId = document.getElementById("dvp-nft-token-id")?.value.trim();
    if (!nftTokenId) { showStatus("dvp-status", "Please enter the NFT Token ID.", "error"); return; }
    showStatus("dvp-status", "⏳ Verifying NFT sell offer on XRPL...", "info");
    try {
        const res = await safeFetch(`${REFEREE_URL}/escrow/${encodeURIComponent(escrowId)}/nft-offer`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ escrow_id: escrowId, nft_token_id: nftTokenId }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Failed to register offer.");
        showStatus("dvp-status",
            "✅ Offer verified! The buyer has been notified to accept the NFT. Payment will release automatically once they accept.",
            "success");
        // Start polling for acceptance
        startNftDvpPolling(escrowId);
    } catch(e) {
        showStatus("dvp-status", `❌ ${e.message}`, "error");
    }
}

function startNftDvpPolling(escrowId) {
    if (_nftDvpPollTimer) clearInterval(_nftDvpPollTimer);
    _nftDvpPollTimer = setInterval(async () => {
        try {
            const res  = await safeFetch(`${REFEREE_URL}/escrow/${encodeURIComponent(escrowId)}/nft-status`);
            const data = await res.json();
            if (data.status === "accepted") {
                clearInterval(_nftDvpPollTimer);
                _nftDvpPollTimer = null;
                showStatus("dvp-status", "🎉 NFT accepted by buyer! Payment is being released to your wallet.", "success");
            } else if (data.status === "expired") {
                clearInterval(_nftDvpPollTimer);
                _nftDvpPollTimer = null;
                showStatus("dvp-status", "⚠️ NFT offer expired. Please create a new sell offer and register it again.", "warning");
            }
        } catch (e) { /* ignore transient poll errors */ }
    }, 10000);
}

// ---------------------------------------------------------------------------
// SELLER — Load job info
// ---------------------------------------------------------------------------
async function loadJobInfo(projectId) {
    if (!projectId) return;
    showStatus("job-info-status", "⏳ Loading job details...", "info");

    try {
        const res  = await safeFetch(`${REFEREE_URL}/escrow/${encodeURIComponent(projectId)}`);
        const data = await res.json();

        if (!res.ok) {
            showStatus("job-info-status", `❌ ${data.detail || "Project not found."}`, "error");
            return;
        }

        const infoPanel = document.getElementById("job-info-panel");
        if (infoPanel) {
            infoPanel.style.display = "block";
            document.getElementById("info-buyer").textContent    = data.buyer_name       || "—";
            document.getElementById("info-task").textContent     = data.task_description || "—";
            document.getElementById("info-amount").textContent   = data.display_amount   || "—";
            document.getElementById("info-deadline").textContent = data.deadline         || "—";
            document.getElementById("info-status").textContent   = data.status           || "—";

            // Show submission attempts
            const attRow = document.getElementById("info-attempts-row");
            const attVal = document.getElementById("info-attempts");
            if (attRow && attVal && data.max_submissions != null) {
                attRow.style.display = "flex";
                const used      = data.submission_count    || 0;
                const max       = data.max_submissions     || 3;
                const remaining = data.attempts_remaining  ?? (max - used);
                let attText = `${used} used of ${max} allowed · ${remaining} remaining`;
                if (remaining === 0) {
                    attText = `⛔ No attempts remaining (${used}/${max} used)`;
                    attVal.style.color = "var(--red)";
                } else if (remaining === 1) {
                    attText = `⚠️ ${remaining} attempt remaining (${used}/${max} used)`;
                    attVal.style.color = "var(--amber, #f59e0b)";
                } else {
                    attVal.style.color = "";
                }
                attVal.textContent = attText;
            }

            // Show live USD equivalent for XRP amounts
            const usdRow = document.getElementById("info-amount-usd-row");
            const usdVal = document.getElementById("info-amount-usd");
            if (data.currency === "XRP" && data.amount_xrp && xrpPriceUsd) {
                const usd = (data.amount_xrp * xrpPriceUsd).toFixed(2);
                const gbp = xrpPriceGbp ? ` · £${(data.amount_xrp * xrpPriceGbp).toFixed(2)} GBP` : "";
                if (usdRow) usdRow.style.display = "flex";
                if (usdVal) usdVal.textContent = `$${usd} USD${gbp}`;
            } else if (data.currency === "RLUSD") {
                if (usdRow) usdRow.style.display = "flex";
                if (usdVal) usdVal.textContent = `≈ $${data.amount_rlusd?.toFixed(2)} USD (RLUSD is pegged 1:1)`;
            } else {
                if (usdRow) usdRow.style.display = "none";
            }
        }

        // Trustline warning
        if (data.trustline_warning) {
            showStatus("job-info-status", data.trustline_warning, "warning");
        } else {
            hideStatus("job-info-status");
        }

        // Show DEX quote panel if seller wants RLUSD and escrow is in XRP
        if (data.seller_currency === "RLUSD" && data.currency === "XRP" && data.amount_xrp) {
            await fetchDexQuote(data.worker_address, data.amount_xrp);
        }

        // REMEDY banner — challenge upheld, one extra attempt granted
        const existingRemedyBanner = document.getElementById("remedy-banner");
        if (existingRemedyBanner) existingRemedyBanner.remove();
        if (data.status === "REMEDY" && !data.remedy_attempt_used) {
            const banner = document.createElement("div");
            banner.id = "remedy-banner";
            banner.style.cssText = "margin-top:1rem;padding:.9rem 1rem;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.35);border-radius:10px;";
            const challengeIds = data.challenge_criteria_ids || [];
            const idsText = challengeIds.length ? ` (criteria: ${challengeIds.join(", ")})` : "";
            banner.innerHTML = `<div style="font-size:.85rem;font-weight:700;color:#d97706;margin-bottom:.3rem;">⚠️ Challenge upheld — remedy attempt available</div>
                <p style="font-size:.8rem;color:var(--text-muted);margin:0;">The buyer challenged this verdict${idsText}. You have been granted one extra submission to address the disputed criteria. Re-submit your work below.</p>`;
            const infoPanel = document.getElementById("job-info-panel");
            if (infoPanel) infoPanel.after(banner);
        }

        // Criteria v2 list with per-criterion results
        const existingCriteriaPanel = document.getElementById("criteria-results-panel");
        if (existingCriteriaPanel) existingCriteriaPanel.remove();
        const criteriaArr = data.criteria_v2 || data.criteria || [];
        const verdicts    = data.evaluation_verdicts || [];
        if (criteriaArr.length > 0) {
            const panel = document.createElement("div");
            panel.id = "criteria-results-panel";
            panel.style.cssText = "margin-top:1rem;padding:.9rem 1rem;background:var(--surface, #f9f9fb);border:1px solid var(--border, #e4e4ea);border-radius:10px;";
            const rows = criteriaArr.map((c, i) => {
                const label   = typeof c === "string" ? c : (c.description || c.name || `Criterion ${i+1}`);
                const verdict = verdicts[i];
                let badge = "";
                if (verdict) {
                    const pass = verdict.pass === true || verdict.pass === "true" || verdict.passed === true;
                    const fail = verdict.pass === false || verdict.pass === "false" || verdict.passed === false;
                    if (pass)      badge = `<span style="font-size:.72rem;font-weight:700;color:#00b97a;background:rgba(0,185,122,.1);padding:.15rem .45rem;border-radius:4px;">PASS</span>`;
                    else if (fail) badge = `<span style="font-size:.72rem;font-weight:700;color:#e5373d;background:rgba(229,55,61,.1);padding:.15rem .45rem;border-radius:4px;">FAIL</span>`;
                }
                return `<div style="display:flex;align-items:flex-start;gap:.6rem;padding:.35rem 0;border-bottom:1px solid var(--border, #e4e4ea);">
                    <span style="flex:1;font-size:.82rem;">${label}</span>${badge}</div>`;
            }).join("");
            panel.innerHTML = `<div style="font-size:.78rem;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:.5rem;">Acceptance Criteria</div>${rows}`;
            const remedyBanner = document.getElementById("remedy-banner");
            const infoPanel    = document.getElementById("job-info-panel");
            if (remedyBanner) remedyBanner.after(panel);
            else if (infoPanel) infoPanel.after(panel);
        }

        // NFT DvP panel — shown when work passed but awaiting NFT transfer
        const dvpPanel = document.getElementById("nft-dvp-seller-panel");
        if (data.nft_dvp && data.status === "PASS_AWAITING_NFT") {
            if (dvpPanel) {
                dvpPanel.style.display = "block";
            } else {
                // Inject panel dynamically
                const submitSection = document.getElementById("submit-section") || document.getElementById("job-info-panel");
                if (submitSection) {
                    const panel = document.createElement("div");
                    panel.id = "nft-dvp-seller-panel";
                    panel.style.cssText = "margin-top:1rem;padding:1rem;background:rgba(16,185,129,.06);border:1px solid rgba(16,185,129,.2);border-radius:10px;";
                    panel.innerHTML = `
                        <div style="font-size:.85rem;font-weight:700;color:#10b981;margin-bottom:.5rem;">✅ Work passed! Transfer your NFT to release payment.</div>
                        <p style="font-size:.8rem;color:var(--text-muted);margin-bottom:.75rem;">
                            Create an NFTokenCreateOffer in Xaman with:<br>
                            &bull; Destination = ${data.buyer_address || "buyer's wallet"}<br>
                            &bull; Amount = 0 (payment comes from escrow)<br>
                            Then paste the NFT Token ID below.
                        </p>
                        <input type="text" id="dvp-nft-token-id" placeholder="NFT Token ID (64-char hex)" style="width:100%;margin-bottom:.5rem;">
                        <button onclick="registerNftOffer('${projectId}')" style="padding:.55rem 1.2rem;background:#10b981;color:#fff;border:none;border-radius:7px;font-weight:700;cursor:pointer;font-size:.85rem;">Register NFT Offer</button>
                        <div class="status-msg" id="dvp-status" style="margin-top:.5rem;"></div>
                    `;
                    submitSection.parentNode.insertBefore(panel, submitSection.nextSibling);
                }
            }
            // If offer already created, start polling
            if (data.nft_dvp_status === "offer_created") {
                startNftDvpPolling(projectId);
            }
        } else if (dvpPanel) {
            dvpPanel.style.display = "none";
        }

        console.log("✅ Job info loaded:", data);

    } catch (err) {
        showStatus("job-info-status", `❌ Error loading job: ${err.message}`, "error");
    }
}

// ---------------------------------------------------------------------------
// STEP 2 — SUBMIT WORK FOR AUDIT
// ---------------------------------------------------------------------------
async function submitWork() {
    const btn = document.getElementById("submit-btn");

    const projectID   = document.getElementById("worker-project-id")?.value.trim();
    const workProof   = document.getElementById("work-proof")?.value.trim();
    const callbackUrl = document.getElementById("callback-url")?.value.trim() || null;

    const evidenceLinksCheck = Array.from(document.querySelectorAll("#evidence-links-container .evidence-link-input"))
        .map(el => el.value.trim()).filter(Boolean);
    const nftTokenIdCheck = document.getElementById("nft-token-id-field")?.value.trim();
    const vcJwtCheck      = document.getElementById("vc-jwt-field")?.value.trim();

    const hasProof = workProof || evidenceLinksCheck.length > 0 || workerFiles.length > 0 || nftTokenIdCheck || vcJwtCheck;
    if (!projectID || !hasProof) {
        const msg = !projectID
            ? "❌ Please enter your Receipt Code."
            : "❌ Please provide at least one form of proof: a description, URL, file upload, NFT token ID, or Verifiable Credential.";
        showStatus("submit-status", msg, "error");
        return;
    }

    if (btn) btn.disabled = true;
    const evidenceLinks = Array.from(document.querySelectorAll("#evidence-links-container .evidence-link-input"))
        .map(el => el.value.trim()).filter(Boolean);
    const linkMsg = evidenceLinks.length > 0
        ? `⏳ Fetching ${evidenceLinks.length} evidence link${evidenceLinks.length > 1 ? "s" : ""} and submitting for AI audit…`
        : "⏳ Submitting work for verification...";
    showStatus("submit-status", linkMsg, "info");

    const nftTokenId          = document.getElementById("nft-token-id-field")?.value.trim() || null;
    const nftWallet           = document.getElementById("nft-wallet-field")?.value.trim() || null;
    const vcJwt               = document.getElementById("vc-jwt-field")?.value.trim() || null;
    const submitToken         = document.getElementById("worker-submit-token")?.value.trim() || null;

    const submitBody = JSON.stringify({
        escrow_id:          projectID,
        evaluate_token:     submitToken          || undefined,
        work:               workProof,
        callback_url:       callbackUrl,
        worker_attachments: workerFiles.filter(f => f.data).map(f => ({
            filename: f.filename, mime_type: f.mime_type, data: f.data,
        })),
        evidence_links: evidenceLinks,
        nft_token_id:          nftTokenId          || undefined,
        nft_wallet:            nftWallet            || undefined,
        vc_jwt:                vcJwt                || undefined,
    });

    const MAX_RETRIES = 5;
    let res;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            res = await safeFetch(`${REFEREE_URL}/evaluate`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: submitBody,
            });
            break; // success — exit retry loop
        } catch (err) {
            if (attempt < MAX_RETRIES) {
                showStatus("submit-status",
                    `⏳ Server is waking up… (attempt ${attempt}/${MAX_RETRIES}) — this can take up to 30 seconds.`,
                    "info");
                await new Promise(r => setTimeout(r, 4000));
            } else {
                throw err; // rethrow after final attempt
            }
        }
    }

    try {

        const result = await res.json();
        console.log("📋 Audit response:", result);

        if (res.status === 429) {
            // Submission limit reached — offer purchase option
            const projectID = document.getElementById("worker-project-id")?.value.trim();
            showStatus(
                "submit-status",
                `⛔ Submission limit reached.\n\n${result.detail}`,
                "error"
            );
            showPurchaseAttemptPanel(projectID);
            if (btn) btn.disabled = false;
            return;
        }

        if (res.status === 403 && typeof result.detail === "string") {
            throw new Error(result.detail + (submitToken ? "" : " Enter your submit token above."));
        }
        if (!res.ok) throw new Error(result.detail || "Audit request failed.");

        lastEvaluateResult = result;
        const verdict      = result.verdict;

        // NFT DvP — work passed but awaiting NFT transfer
        if (result.status === "pass_awaiting_nft") {
            showVerdictPanel(verdict);
            showStatus("submit-status",
                `✅ Work PASSED! Score: ${verdict?.score}/100\n\n` +
                `🔄 NFT Delivery required before payment releases.\n\n` +
                (result.nft_dvp_instructions || "Create an NFTokenCreateOffer in Xaman and register it below."),
                "success");
            // Inject NFT DvP panel below submit section
            const existingDvpPanel = document.getElementById("nft-dvp-seller-panel");
            if (!existingDvpPanel) {
                const submitSection = document.getElementById("submit-status");
                if (submitSection && submitSection.parentNode) {
                    const panel = document.createElement("div");
                    panel.id = "nft-dvp-seller-panel";
                    panel.style.cssText = "margin-top:1rem;padding:1rem;background:rgba(16,185,129,.06);border:1px solid rgba(16,185,129,.2);border-radius:10px;";
                    panel.innerHTML = `
                        <div style="font-size:.85rem;font-weight:700;color:#10b981;margin-bottom:.5rem;">🔄 Register your NFT sell offer</div>
                        <p style="font-size:.8rem;color:var(--text-muted);margin-bottom:.75rem;">
                            In Xaman: create an NFTokenCreateOffer<br>
                            &bull; Destination = ${result.buyer_address || "buyer's wallet"}<br>
                            &bull; Amount = 0<br>
                            Then paste the NFT Token ID below.
                        </p>
                        <input type="text" id="dvp-nft-token-id" placeholder="NFT Token ID (64-char hex)" style="width:100%;margin-bottom:.5rem;">
                        <button onclick="registerNftOffer('${result.escrow_id}')" style="padding:.55rem 1.2rem;background:#10b981;color:#fff;border:none;border-radius:7px;font-weight:700;cursor:pointer;font-size:.85rem;">Register NFT Offer</button>
                        <div class="status-msg" id="dvp-status" style="margin-top:.5rem;"></div>
                    `;
                    submitSection.parentNode.insertBefore(panel, submitSection.nextSibling);
                }
            }
            if (btn) btn.disabled = false;
            return;
        }

        if (result.status === "approved") {
            showVerdictPanel(verdict);

            if (result.auto_finish_queued) {
                // ── Happy path: payment is being released automatically ──
                showStatus(
                    "submit-status",
                    `✅ APPROVED! Score: ${verdict.score}/100\n\n` +
                    `🎉 Payment is being released to your wallet automatically — no further action needed.\n` +
                    `${verdict.summary}`,
                    "success"
                );

                // Show DEX swap option if seller wants RLUSD and there's a quote
                if (result.seller_currency === "RLUSD" && result.dex_quote_rlusd) {
                    showDexSwapPanel(result);
                }

                // Show a minimal receipt / fallback section
                showAutoFinishReceipt(result);

            } else {
                // ── Fallback: auto-finish couldn't run (missing sequence etc.) ──
                showStatus(
                    "submit-status",
                    `✅ APPROVED! Score: ${verdict.score}/100\n${verdict.summary}\n\n` +
                    `⚠️ Automatic payment release unavailable — please claim manually below.`,
                    "warning"
                );
                showManualClaimSection(result);
            }

        } else {
            showStatus(
                "submit-status",
                `❌ REJECTED — Score: ${verdict.score}/100\n${verdict.summary}`,
                "error"
            );
            showVerdictPanel(verdict);
        }

    } catch (err) {
        showStatus("submit-status", `❌ ${err.message}`, "error");
    } finally {
        if (btn) btn.disabled = false;
    }
}

// ---------------------------------------------------------------------------
// VERDICT PANEL
// ---------------------------------------------------------------------------
function showVerdictPanel(verdict) {
    const panel = document.getElementById("verdict-panel");
    if (!panel) return;
    panel.style.display = "block";

    const setEl = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val || "—"; };
    setEl("verdict-result",  verdict.verdict);
    setEl("verdict-score",   `${verdict.score}/100`);
    setEl("verdict-summary", verdict.summary);
    setEl("verdict-details", verdict.details);

    const metEl    = document.getElementById("verdict-met");
    const failedEl = document.getElementById("verdict-failed");
    if (metEl    && verdict.criteria_met?.length)    metEl.innerHTML    = verdict.criteria_met.map(c    => `<li>✓ ${esc(c)}</li>`).join("");
    if (failedEl && verdict.criteria_failed?.length) failedEl.innerHTML = verdict.criteria_failed.map(c => `<li>✕ ${esc(c)}</li>`).join("");

    const header = document.getElementById("verdict-header");
    const badge  = document.getElementById("verdict-result");
    if (header) { header.classList.remove("pass", "fail"); header.classList.add(verdict.verdict === "PASS" ? "pass" : "fail"); }
    if (badge)  { badge.classList.remove("pass", "fail");  badge.classList.add(verdict.verdict  === "PASS" ? "pass" : "fail"); }
}

// ---------------------------------------------------------------------------
// AUTO-FINISH RECEIPT (shown after auto-finish is queued)
// ---------------------------------------------------------------------------
function showAutoFinishReceipt(result) {
    const section = document.getElementById("auto-finish-receipt");
    if (!section) return;
    section.style.display = "block";

    const amountStr = result.currency === "RLUSD"
        ? `${result.amount_rlusd} RLUSD (≈ $${result.amount_rlusd?.toFixed(2)} USD)`
        : `${result.amount_xrp} XRP${xrpPriceUsd ? ` (≈ $${(result.amount_xrp * xrpPriceUsd).toFixed(2)} USD)` : ""}`;

    const addrEl = document.getElementById("receipt-worker-address");
    const amtEl  = document.getElementById("receipt-amount");
    if (addrEl) addrEl.textContent = result.worker_address || "—";
    if (amtEl)  amtEl.textContent  = amountStr;

    if (window.lucide) lucide.createIcons();
}

// ---------------------------------------------------------------------------
// DEX SWAP PANEL (shown when seller wants RLUSD, auto-finish delivered XRP)
// ---------------------------------------------------------------------------
function showDexSwapPanel(result) {
    const panel = document.getElementById("dex-swap-panel");
    if (!panel) return;
    panel.style.display = "block";

    const quoteEl = document.getElementById("dex-swap-quote");
    if (quoteEl && result.dex_quote_rlusd) {
        quoteEl.textContent =
            `~${result.dex_quote_rlusd.toFixed(4)} RLUSD for ${result.amount_xrp} XRP`;
    }

    // Store data for the swap button
    panel.dataset.xrpAmount    = result.amount_xrp;
    panel.dataset.workerAddr   = result.worker_address;
    panel.dataset.rlusdIssuer  = result.rlusd_issuer || "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De";
    panel.dataset.estimatedRlusd = result.dex_quote_rlusd;

    if (window.lucide) lucide.createIcons();
}

async function triggerDexSwap() {
    const panel = document.getElementById("dex-swap-panel");
    if (!panel) return;

    const xrpAmount      = parseFloat(panel.dataset.xrpAmount);
    const workerAddress  = panel.dataset.workerAddr;
    const rlusdIssuer    = panel.dataset.rlusdIssuer;
    const estimatedRlusd = parseFloat(panel.dataset.estimatedRlusd);

    if (!xrpAmount || !workerAddress || !estimatedRlusd) {
        showStatus("dex-swap-status", "❌ Missing quote data. Please refresh.", "error");
        return;
    }

    showStatus("dex-swap-status", "⏳ Opening Xaman for RLUSD swap...", "info");

    const minRlusd = (estimatedRlusd * 0.98).toFixed(6);

    const offerTx = {
        TransactionType: "OfferCreate",
        TakerPays: { currency: "RLUSD", issuer: rlusdIssuer, value: minRlusd },
        TakerGets: String(Math.floor(xrpAmount * 1_000_000)),
    };

    try {
        const res  = await safeFetch(`${REFEREE_URL}/xumm/create-payload`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ txjson: offerTx }),
        });
        const data = await res.json();
        if (data.nextUrl) {
            window.open(data.nextUrl, "_blank");
            showStatus(
                "dex-swap-status",
                `✅ Xaman opened — sign to receive ~${estimatedRlusd.toFixed(4)} RLUSD\n(minimum ${minRlusd} RLUSD with 2% slippage protection)`,
                "success"
            );
        } else {
            throw new Error("Xaman did not return a sign URL.");
        }
    } catch (err) {
        showStatus("dex-swap-status", `❌ Swap failed: ${err.message}`, "error");
    }
}

// ---------------------------------------------------------------------------
// MANUAL CLAIM SECTION (fallback only)
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// PURCHASE EXTRA SUBMISSION ATTEMPT
// ---------------------------------------------------------------------------
async function showPurchaseAttemptPanel(escrowId) {
    // Insert a purchase panel into the submit area if not already present
    let panel = document.getElementById("purchase-attempt-panel");
    if (!panel) {
        panel = document.createElement("div");
        panel.id = "purchase-attempt-panel";
        panel.className = "info-callout";
        panel.style.cssText = "margin-top:1rem;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.25);";
        const submitBtn = document.getElementById("submit-btn");
        submitBtn?.parentNode?.insertBefore(panel, submitBtn.nextSibling);
    }
    // Fetch live XRP price to show the $0.05 equivalent
    let xrpLabel = "";
    try {
        const pr = await safeFetch(`${REFEREE_URL}/xrp/price`);
        const pd = await pr.json();
        if (pd.usd && pd.usd > 0) {
            const xrpAmt = (0.05 / pd.usd).toFixed(4);
            xrpLabel = ` (≈ ${xrpAmt} XRP)`;
        }
    } catch (_) {}

    panel.innerHTML = `
        <i data-lucide="zap" style="color:var(--amber,#f59e0b);flex-shrink:0;"></i>
        <div>
            <strong>Need another attempt?</strong> Pay $0.05${xrpLabel} to unlock one more submission.
            <div style="margin-top:.6rem;display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-secondary btn-sm" id="buy-attempt-btn" onclick="purchaseExtraAttempt('${esc(escrowId)}')">
                    <i data-lucide="plus-circle"></i> Buy extra attempt ($0.05${xrpLabel})
                </button>
            </div>
            <div class="status-msg" id="purchase-attempt-status" style="margin-top:.5rem;"></div>
        </div>`;
    lucide.createIcons();
}

async function purchaseExtraAttempt(escrowId) {
    const btn = document.getElementById("buy-attempt-btn");
    if (btn) btn.disabled = true;
    showStatus("purchase-attempt-status", "⏳ Opening Xaman to pay the fee…", "info");

    try {
        const res  = await safeFetch(`${REFEREE_URL}/xumm/fee-payload`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
        });
        const data = await res.json();
        if (!data.nextUrl) throw new Error("No Xaman URL returned.");

        window.open(data.nextUrl, "_blank");
        showStatus("purchase-attempt-status", "Sign the fee payment in Xaman, then wait…", "info");

        // Poll until signed
        let attempts = 0;
        const poll = setInterval(async () => {
            attempts++;
            if (attempts > 60) { clearInterval(poll); showStatus("purchase-attempt-status", "Timed out waiting for payment.", "error"); return; }
            try {
                const pr   = await safeFetch(`${REFEREE_URL}/xumm/payload/${data.uuid}`);
                const pd   = await pr.json();
                if (pd.signed && pd.tx_hash) {
                    clearInterval(poll);
                    // Submit purchase
                    const cr = await safeFetch(`${REFEREE_URL}/evaluate/purchase-attempt`, {
                        method: "POST", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ escrow_id: escrowId, fee_hash: pd.tx_hash }),
                    });
                    const cd = await cr.json();
                    if (!cr.ok) throw new Error(cd.detail || "Purchase failed.");
                    showStatus("purchase-attempt-status",
                        `✅ Extra attempt unlocked! You now have ${cd.attempts_remaining} attempt${cd.attempts_remaining !== 1 ? "s" : ""} remaining.`,
                        "success"
                    );
                    // Remove the panel and re-enable submit
                    const panel = document.getElementById("purchase-attempt-panel");
                    if (panel) panel.remove();
                    const submitBtn = document.getElementById("submit-btn");
                    if (submitBtn) submitBtn.disabled = false;
                    // Reload job info to show updated count
                    loadJobInfo(escrowId);
                }
            } catch(e) {
                clearInterval(poll);
                showStatus("purchase-attempt-status", `❌ ${e.message}`, "error");
                if (btn) btn.disabled = false;
            }
        }, 3000);

    } catch(err) {
        showStatus("purchase-attempt-status", `❌ ${err.message}`, "error");
        if (btn) btn.disabled = false;
    }
}

function showManualClaimSection(result) {
    const section = document.getElementById("claim-section");
    if (!section) return;
    section.style.display = "block";

    section.dataset.fulfillment   = result.fulfillment;
    section.dataset.workerAddress = result.worker_address;
    section.dataset.condition     = result.condition;

    if (result.escrow_sequence) {
        const seqField = document.getElementById("escrow-sequence");
        if (seqField) seqField.value = result.escrow_sequence;
    }
    if (result.buyer_address) {
        const ownerField = document.getElementById("escrow-owner");
        if (ownerField) ownerField.value = result.buyer_address;
    }
}

async function claimFromPanel() {
    const section = document.getElementById("claim-section");
    const seq     = document.getElementById("escrow-sequence")?.value.trim();
    const owner   = document.getElementById("escrow-owner")?.value.trim();

    if (!section || !seq || !owner) {
        showStatus("claim-status", "❌ Escrow sequence and buyer wallet are required.", "error");
        return;
    }

    showStatus("claim-status", "⏳ Opening Xaman to claim...", "info");

    try {
        const finishTx = {
            TransactionType: "EscrowFinish",
            Account:         section.dataset.workerAddress,
            Owner:           owner,
            OfferSequence:   parseInt(seq),
            Fulfillment:     section.dataset.fulfillment?.toUpperCase(),
            Condition:       section.dataset.condition?.toUpperCase(),
            Fee:             "5000",
        };

        const res  = await safeFetch(`${REFEREE_URL}/xumm/create-payload`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ txjson: finishTx }),
        });
        const data = await res.json();

        if (data.nextUrl) {
            window.open(data.nextUrl, "_blank");
            showStatus("claim-status", "✅ Xaman opened — sign to claim your payment.", "success");
        } else {
            throw new Error("Xaman did not return a sign URL.");
        }
    } catch (err) {
        showStatus("claim-status", `❌ ${err.message}`, "error");
    }
}

// ---------------------------------------------------------------------------
// DEX QUOTE (pre-submission display)
// ---------------------------------------------------------------------------
async function fetchDexQuote(workerAddress, xrpAmount) {
    if (!workerAddress || !xrpAmount) return;

    const quotePanel = document.getElementById("dex-quote-panel");
    const quoteText  = document.getElementById("dex-quote-text");
    const trustWarn  = document.getElementById("dex-trust-warning");

    if (quotePanel) quotePanel.style.display = "block";
    if (quoteText)  quoteText.textContent    = "⏳ Fetching live quote...";
    if (trustWarn)  trustWarn.style.display  = "none";

    try {
        const res  = await safeFetch(`${REFEREE_URL}/dex/quote`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ worker_address: workerAddress, xrp_amount: xrpAmount }),
        });
        const data = await res.json();
        dexQuoteData = data;

        if (!data.trust_line_ok) {
            if (quoteText) quoteText.textContent = "⚠️ No RLUSD trust line found on your wallet.";
            if (trustWarn) { trustWarn.style.display = "block"; trustWarn.textContent = data.trust_line_instructions; }
            return;
        }
        if (data.estimated_rlusd) {
            const rate = (data.estimated_rlusd / data.xrp_amount).toFixed(4);
            if (quoteText) quoteText.textContent =
                `~${data.estimated_rlusd.toFixed(4)} RLUSD for ${data.xrp_amount} XRP` +
                `  (rate: 1 XRP ≈ ${rate} RLUSD)` +
                (data.slippage_warning ? "  ⚠️ High slippage detected" : "");
        } else {
            if (quoteText) quoteText.textContent = "⚠️ No liquidity path found. Consider receiving XRP instead.";
        }
    } catch (err) {
        if (quoteText) quoteText.textContent = "❌ Could not fetch quote.";
    }
}

function onSellerCurrencyChange() {
    const currency   = document.getElementById("payout-currency")?.value;
    const quotePanel = document.getElementById("dex-quote-panel");
    if (currency === "RLUSD") {
        if (quotePanel) quotePanel.style.display = "block";
        const quoteText = document.getElementById("dex-quote-text");
        if (quoteText) quoteText.textContent = "Look up your Receipt Code above to see a live quote.";
    } else {
        if (quotePanel) quotePanel.style.display = "none";
        dexQuoteData = null;
    }
}

// ---------------------------------------------------------------------------
// COPY HELPERS
// ---------------------------------------------------------------------------
function copyProjectId() {
    const id = document.getElementById("share-project-id")?.textContent?.trim();
    if (!id) return;
    navigator.clipboard.writeText(id).then(() => {
        const btn = document.getElementById("copy-btn");
        if (btn) {
            btn.innerHTML = '<i data-lucide="check"></i> Copied!';
            if (window.lucide) lucide.createIcons();
            setTimeout(() => {
                btn.innerHTML = '<i data-lucide="copy"></i> Copy Code';
                if (window.lucide) lucide.createIcons();
            }, 2000);
        }
    });
}

function copyWorkerLink() {
    const id = document.getElementById("share-project-id")?.textContent?.trim();
    if (!id) return;
    const link = `${window.location.origin}${window.location.pathname}?worker=${encodeURIComponent(id)}`;
    navigator.clipboard.writeText(link).then(() => {
        showStatus("init-status", `✅ Seller link copied!\n${link}`, "success");
    });
}

// ---------------------------------------------------------------------------
// COLLECT DELIVERY PAGE
// ---------------------------------------------------------------------------
const REFEREE_URL_COLLECT = "https://mcp.cryptovault.co.uk";

async function loadDelivery(escrowId) {
    document.getElementById("hero-section").style.display = "none";
    document.getElementById("main-tabs").style.display    = "none";
    document.getElementById("panel-buyer").style.display  = "none";
    document.getElementById("panel-worker").style.display = "none";
    document.querySelectorAll(".flow-section, .compare-section, .use-cases-title, .use-cases")
        .forEach(el => el.style.display = "none");

    const panel   = document.getElementById("collect-panel");
    const loading = document.getElementById("collect-loading");
    const error   = document.getElementById("collect-error");
    const content = document.getElementById("collect-content");
    const expired = document.getElementById("collect-expired");

    panel.style.display = "block";
    lucide.createIcons();

    try {
        const res  = await fetch(`${REFEREE_URL_COLLECT}/escrow/${encodeURIComponent(escrowId)}/delivery`);
        const data = await res.json();
        loading.style.display = "none";

        if (res.status === 410) {
            expired.style.display = "block";
            document.getElementById("collect-expired-id").textContent = escrowId;
            lucide.createIcons();
            return;
        }
        if (!res.ok) {
            error.style.display = "block";
            error.textContent   = data.detail || "Could not load delivery.";
            return;
        }

        content.style.display = "block";

        if (data.delivered_at) {
            document.getElementById("collect-delivered-at").textContent =
                "Delivered " + new Date(data.delivered_at).toLocaleString("en-GB", {dateStyle:"long", timeStyle:"short"});
        }

        const v = data.verdict || {};
        document.getElementById("collect-score").textContent   = v.score != null ? `Score: ${v.score}/100` : "";
        document.getElementById("collect-summary").textContent = v.summary || "";
        document.getElementById("collect-work-text").textContent = data.work || "(no text submitted)";

        // Show auto-finish tx hash if available
        if (data.auto_finish_hash) {
            const hashEl = document.getElementById("collect-tx-hash");
            if (hashEl) {
                hashEl.style.display = "block";
                hashEl.innerHTML = `Payment tx: <a href="https://livenet.xrpl.org/transactions/${esc(data.auto_finish_hash)}" target="_blank" style="color:var(--blue);font-family:monospace;">${esc(data.auto_finish_hash.substring(0, 20))}…</a>`;
            }
        }

        const atts = data.attachments || [];
        if (atts.length > 0) {
            document.getElementById("collect-attachments-section").style.display = "block";
            document.getElementById("collect-attachments-list").innerHTML = atts.map(a => {
                if (a.data) {
                    const blob = b64toBlob(a.data, a.mime_type);
                    const url  = URL.createObjectURL(blob);
                    return `<a href="${url}" download="${esc(a.filename)}" style="display:flex;align-items:center;gap:6px;background:rgba(255,255,255,.7);border:1px solid rgba(255,255,255,.85);border-radius:8px;padding:6px 12px;font-size:.78rem;font-weight:600;text-decoration:none;color:var(--text);">
                        <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#0066FF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                        ${esc(a.filename)}</a>`;
                }
                return `<div style="display:flex;align-items:center;gap:6px;background:rgba(255,255,255,.5);border:1px solid rgba(255,255,255,.7);border-radius:8px;padding:6px 12px;font-size:.78rem;color:var(--text-muted);">📎 ${esc(a.filename)}</div>`;
            }).join("");
        }

        if (data.expires_at) {
            const exp      = new Date(data.expires_at);
            const daysLeft = Math.ceil((exp - new Date()) / 86400000);
            document.getElementById("collect-expiry-text").textContent =
                `This delivery will be permanently deleted on ${exp.toLocaleString("en-GB", {dateStyle:"long", timeStyle:"short"})} (${daysLeft} day${daysLeft !== 1 ? "s" : ""} remaining). Please save any files you need.`;
        }

        lucide.createIcons();

    } catch(e) {
        loading.style.display = "none";
        error.style.display   = "block";
        error.textContent     = "Network error loading delivery. Please try again.";
        console.error(e);
    }
}

function b64toBlob(b64, mimeType) {
    const bytes = atob(b64);
    const arr   = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
    return new Blob([arr], {type: mimeType});
}

// Auto-trigger from URL params
(function() {
    const params      = new URLSearchParams(window.location.search);
    const collectId   = params.get("collect");
    const workerId    = params.get("worker");
    const workerEmail = params.get("worker_email");
    const amount      = params.get("amount");
    if (collectId) {
        loadDelivery(collectId.trim().toUpperCase());
    } else if (workerId) {
        switchTab("worker");
        const f = document.getElementById("worker-project-id");
        if (f) { f.value = workerId; loadJobInfo(workerId); }
        // ?worker=ID&t=TOKEN: fill the submit token, then drop it from the address bar so it is not kept in history or sent as a referrer
        const tokenParam = params.get("t");
        const tf = document.getElementById("worker-submit-token");
        if (tokenParam && tf) {
            tf.value = tokenParam.trim();
            try {
                params.delete("t");
                const qs = params.toString();
                history.replaceState(null, "", window.location.pathname + (qs ? "?" + qs : "") + window.location.hash);
            } catch (e) { /* the field stays filled either way */ }
        }
    }
    if (workerEmail) {
        const ef = document.getElementById("worker-email-field");
        if (ef) ef.value = decodeURIComponent(workerEmail);
    }
    if (amount) {
        const af = document.getElementById("amt");
        if (af && !af.value) af.value = amount;
    }
})();

// ---------------------------------------------------------------------------
// DYNAMIC LINK FIELDS (spec links + evidence links)
// ---------------------------------------------------------------------------
function addLinkField(containerId, btnId, maxExtra) {
    const container = document.getElementById(containerId);
    const btn       = document.getElementById(btnId);
    if (!container || !btn) return;
    const current = container.querySelectorAll("input").length;
    if (current >= maxExtra + 1) return;  // already at max (1 default + maxExtra added)

    const input = document.createElement("input");
    input.type  = "url";
    input.className = containerId.startsWith("spec") ? "spec-link-input" : "evidence-link-input";
    input.placeholder = `https://… link ${current + 1} (optional)`;
    input.style.marginBottom = "6px";
    container.appendChild(input);

    // Hide button if at max
    if (container.querySelectorAll("input").length >= maxExtra + 1) {
        btn.style.display = "none";
    }
    if (window.lucide) lucide.createIcons();
}


// ---------------------------------------------------------------------------
// PROOF RESTRICTION SEARCHES (NFT issuer / Domain / VC issuer)
// ---------------------------------------------------------------------------

let _issuerTimer = null;
async function issuerSearch(query, resultsId, targetId, wrapId, rgb) {
    const resultsEl = document.getElementById(resultsId);
    const statusEl  = document.getElementById(targetId.replace('-field', '-status') + 'x') ||
                      document.getElementById('nft-issuer-status');
    if (!query || query.length < 2) {
        if (resultsEl) resultsEl.style.display = "none";
        return;
    }
    // Direct wallet address
    if (query.startsWith("r") && query.length > 20) {
        const target = document.getElementById(targetId);
        if (target) target.value = query;
        if (resultsEl) resultsEl.style.display = "none";
        setProofVerified(wrapId, rgb, `Wallet address set — no registry record found`);
        return;
    }
    clearTimeout(_issuerTimer);
    _issuerTimer = setTimeout(async () => {
        try {
            const res = await safeFetch(`${REFEREE_URL}/nft/issuers?limit=50`);
            const q = query.toLowerCase();
            let items = [];
            if (res.ok) {
                const d = await res.json();
                items = (d.issuers || [])
                    .filter(i => i.name?.toLowerCase().includes(q) || i.category?.toLowerCase().includes(q) || i.website?.toLowerCase().includes(q))
                    .map(i => ({ name: i.name, wallet: i.all_wallets?.[0] || i.wallet_address, category: i.category, verified: i.verified, website: i.website }));
            }
            if (!resultsEl) return;
            if (!items.length) {
                // If query looks like a domain, check /domain/preview (fetches TOML + Bithomp)
                const looksLikeDomain = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(query.trim());
                if (looksLikeDomain) {
                    resultsEl.innerHTML = `<div style="padding:10px 12px;font-size:.78rem;color:var(--text-muted);">Checking ${query} on Bithomp…</div>`;
                    resultsEl.style.display = "block";
                    try {
                        const pr = await fetch(`${REFEREE_URL}/domain/preview?domain=${encodeURIComponent(query)}`);
                        const pd = await pr.json();
                        if (pd.status === "bithomp_verified" && pd.wallet) {
                            const div = document.createElement("div");
                            div.style.cssText = "padding:10px 12px;cursor:pointer;font-size:.8rem;display:flex;flex-direction:column;gap:3px;";
                            div.addEventListener("mouseover", () => div.style.background = "rgba(0,102,255,.04)");
                            div.addEventListener("mouseout",  () => div.style.background = "");
                            div.addEventListener("click", () => selectIssuer(pd.wallet, query, targetId, resultsId, wrapId, rgb));
                            div.innerHTML = `<div style="font-weight:600;color:var(--text);">${esc(query)}</div>
                                <div style="display:flex;align-items:center;gap:6px;">
                                    <span style="font-size:.62rem;padding:1px 5px;border-radius:8px;background:rgba(16,185,129,.15);color:#10b981;border:1px solid rgba(16,185,129,.25);">✓ Verified on Bithomp</span>
                                    <span style="font-size:.68rem;color:var(--text-muted);font-family:monospace;">${esc(pd.wallet.slice(0,8))}…</span>
                                </div>`;
                            resultsEl.innerHTML = "";
                            resultsEl.appendChild(div);
                            resultsEl.style.display = "block";
                            return;
                        } else if (pd.status === "toml_found" && pd.wallets?.length) {
                            const div = document.createElement("div");
                            div.style.cssText = "padding:10px 12px;cursor:pointer;font-size:.8rem;display:flex;flex-direction:column;gap:3px;";
                            div.addEventListener("mouseover", () => div.style.background = "rgba(0,102,255,.04)");
                            div.addEventListener("mouseout",  () => div.style.background = "");
                            div.addEventListener("click", () => selectIssuer(pd.wallets[0], query, targetId, resultsId, wrapId, rgb));
                            div.innerHTML = `<div style="font-weight:600;color:var(--text);">${esc(query)}</div>
                                <div><span style="font-size:.62rem;padding:1px 5px;border-radius:8px;background:rgba(99,102,241,.1);color:#818cf8;border:1px solid rgba(99,102,241,.2);">xrp-ledger.toml found · not Bithomp verified</span></div>`;
                            resultsEl.innerHTML = "";
                            resultsEl.appendChild(div);
                            resultsEl.style.display = "block";
                            return;
                        }
                    } catch(e) {}
                }
                const bithompHint = looksLikeDomain
                    ? `<div style="font-size:.7rem;color:var(--text-muted);margin-top:6px;">Look up their wallet on <a href="https://bithomp.com/explorer/${encodeURIComponent(query)}" target="_blank" style="color:#818cf8;text-decoration:none;">Bithomp ↗</a>, then paste it below.</div>`
                    : "";
                resultsEl.innerHTML = `
                    <div style="padding:10px 12px;font-size:.78rem;line-height:1.6;">
                        <div style="color:var(--text-muted);margin-bottom:8px;">
                            <strong style="color:var(--text);">"${query}"</strong> isn't in the AgentTrust registry yet.
                        </div>
                        ${bithompHint}
                        <div style="font-size:.74rem;color:#a855f7;font-weight:600;margin-bottom:4px;margin-top:6px;">Know their XRPL wallet address? Paste it here:</div>
                        <input type="text" placeholder="rXXX… wallet address"
                            style="width:100%;font-size:.78rem;padding:5px 8px;border-radius:6px;background:#fff;border:1px solid rgba(168,85,247,.4);color:var(--text);box-sizing:border-box;"
                            oninput="applyManualIssuerWallet(this.value)">
                        <div style="font-size:.7rem;color:var(--text-muted);margin-top:6px;">Or ask them to register: <a href="https://agenttrustxrpl.com/marketplace/claim.html" target="_blank" style="color:#818cf8;text-decoration:none;">AgentTrust Issuer Registry →</a></div>
                    </div>`;
                resultsEl.style.display = "block";
                return;
            }
            resultsEl.innerHTML = "";
            items.slice(0,8).forEach(r => {
                const badge = r.verified === "verified"
                    ? `<span style="font-size:.62rem;padding:1px 5px;border-radius:8px;background:rgba(16,185,129,.15);color:#10b981;border:1px solid rgba(16,185,129,.25);">✓ AgentTrust verified${r.category ? " · " + esc(r.category) : ""}</span>`
                    : `<span style="font-size:.62rem;padding:1px 5px;border-radius:8px;background:rgba(99,102,241,.1);color:#818cf8;border:1px solid rgba(99,102,241,.2);">◎ Public record${r.category ? " · " + esc(r.category) : ""}</span>`;
                const div = document.createElement("div");
                div.style.cssText = "padding:8px 12px;cursor:pointer;font-size:.8rem;border-bottom:1px solid rgba(0,0,0,.06);display:flex;flex-direction:column;gap:3px;";
                div.addEventListener("mouseover", () => div.style.background = "rgba(0,102,255,.04)");
                div.addEventListener("mouseout",  () => div.style.background = "");
                div.addEventListener("click", () => selectIssuer(r.wallet || "", r.name, targetId, resultsId, wrapId, rgb));
                div.innerHTML = `<div style="font-weight:600;color:var(--text);">${esc(r.name)}</div>
                    <div style="display:flex;align-items:center;gap:6px;">${badge}${r.website ? `<span style="font-size:.68rem;color:var(--text-muted);font-family:monospace;">${esc(r.website.replace(/https?:\/\//, ""))}</span>` : ""}</div>`;
                resultsEl.appendChild(div);
            });
            resultsEl.style.display = "block";
        } catch(e) { if (resultsEl) resultsEl.style.display = "none"; }
    }, 280);
}


async function applyManualIssuerWallet(val) {
    const wallet = val.trim();
    const target = document.getElementById("nft-issuer-field");
    if (target) target.value = wallet;
    if (!wallet.startsWith("r") || wallet.length < 20) return;
    setProofVerified("pt-nft-wrap", "168,85,247", "Checking wallet…");
    try {
        // Check by wallet address in our registry first
        const res = await fetch(`${REFEREE_URL}/nft/issuers/by-wallet/${wallet}`);
        if (res.ok) {
            const d = await res.json();
            const label = d.verified === "verified" ? "✅ Verified issuer in AgentTrust registry" : `Listed in registry: ${d.name}`;
            setProofVerified("pt-nft-wrap", "168,85,247", label);
            const input = document.getElementById("nft-issuer-search");
            if (input && !input.value) input.value = d.name;
            return;
        }
    } catch(e) {}
    // Fall back to trust score endpoint which checks Bithomp
    try {
        const res = await fetch(`${REFEREE_URL}/wallet/score/${wallet}`);
        if (res.ok) {
            const d = await res.json();
            if (d.verified_issuer) {
                const src = d.verified_issuer.source === "bithomp" ? "Bithomp" : "AgentTrust";
                const name = d.verified_issuer.name || d.verified_issuer.domain || wallet.slice(0,8) + "…";
                setProofVerified("pt-nft-wrap", "16,185,129", `✅ ${name} — verified on ${src}`);
                const input = document.getElementById("nft-issuer-search");
                if (input && !input.value && d.verified_issuer.name) input.value = d.verified_issuer.name;
                return;
            }
        }
    } catch(e) {}
    setProofVerified("pt-nft-wrap", "168,85,247", "Wallet address set — not found in AgentTrust registry or Bithomp");
}

function selectIssuer(wallet, name, targetId, resultsId, wrapId, rgb) {
    const resultsEl = document.getElementById(resultsId);
    const input = document.getElementById("nft-issuer-search");
    if (resultsEl) resultsEl.style.display = "none";
    if (input) input.value = name;
    document.getElementById(targetId).value = wallet || "";
    setProofVerified(wrapId, rgb, wallet ? `✅ AgentTrust verified issuer` : `Issuer selected — no wallet on record`);
}

function setProofVerified(wrapId, rgb, message) {
    const wrap = document.getElementById(wrapId);
    const statusEl = wrapId === "pt-nft-wrap" ? document.getElementById("nft-issuer-status") : null;
    if (wrap) wrap.style.borderColor = `rgba(${rgb},.6)`;
    if (statusEl) statusEl.innerHTML = `<span style="color:rgba(${rgb},1);">${message}</span>`;
}

// Domain search — registry issuers with matching website, + verify button
let _domainTimer = null;
async function domainSearch(query, resultsId, wrapId) {
    const resultsEl = document.getElementById(resultsId);
    const statusEl  = document.getElementById("domain-status");
    if (!query || query.length < 2) {
        if (resultsEl) resultsEl.style.display = "none";
        if (statusEl) statusEl.innerHTML = "";
        return;
    }
    clearTimeout(_domainTimer);
    _domainTimer = setTimeout(async () => {
        try {
            const res = await safeFetch(`${REFEREE_URL}/nft/issuers?limit=50`);
            const d = await res.json();
            const q = query.toLowerCase();
            const matches = (d.issuers || []).filter(i =>
                i.website?.toLowerCase().includes(q) || i.name?.toLowerCase().includes(q)
            );
            if (!resultsEl) return;
            if (matches.length) {
                resultsEl.innerHTML = matches.slice(0,6).map(i => {
                    const domain = (i.website || "").replace(/https?:\/\//, "").replace(/\/$/, "");
                    return `<div onclick="selectDomain('${domain}','${i.name}','${wrapId}')"
                        style="padding:8px 12px;cursor:pointer;font-size:.8rem;border-bottom:1px solid rgba(0,0,0,.06);display:flex;flex-direction:column;gap:2px;"
                        onmouseover="this.style.background='rgba(0,102,255,.04)'" onmouseout="this.style.background=''">
                        <div style="font-weight:600;">${i.name}</div>
                        <div style="display:flex;gap:6px;align-items:center;">
                            <span style="font-size:.7rem;color:var(--text-muted);font-family:monospace;">${domain}</span>
                            <span style="font-size:.62rem;padding:1px 5px;border-radius:8px;background:rgba(16,185,129,.15);color:#10b981;border:1px solid rgba(16,185,129,.25);">✓ AgentTrust</span>
                        </div>
                    </div>`;
                }).join("");
                resultsEl.style.display = "block";
            } else {
                resultsEl.style.display = "none";
            }
            // Always show verify button for what's typed
            if (statusEl) statusEl.innerHTML = `<button type="button" onclick="verifyDomain('${query}','${wrapId}')"
                style="font-size:.72rem;font-weight:600;padding:3px 10px;border-radius:6px;background:rgba(59,130,246,.12);border:1px solid rgba(59,130,246,.25);color:#3b82f6;cursor:pointer;margin-top:4px;">
                🔍 Verify "${query}" on XRPL</button>`;
        } catch(e) {}
    }, 280);
}

function selectDomain(domain, name, wrapId) {
    const input = document.getElementById("required-domain-field");
    const results = document.getElementById("domain-results");
    const status  = document.getElementById("domain-status");
    if (input) input.value = domain;
    if (results) results.style.display = "none";
    if (status) status.innerHTML = `<span style="color:#3b82f6;">✅ ${name} — domain set to ${domain}</span>`;
    const wrap = document.getElementById(wrapId);
    if (wrap) wrap.style.borderColor = "rgba(59,130,246,.6)";
}

async function verifyDomain(domain, wrapId) {
    const status = document.getElementById("domain-status");
    if (status) status.innerHTML = `<span style="color:var(--text-muted);">Checking ${domain}…</span>`;
    const wrap = document.getElementById(wrapId);
    try {
        const res = await fetch(`${REFEREE_URL}/domain/preview?domain=${encodeURIComponent(domain)}`);
        const d = await res.json();
        if (d.status === "registry_verified") {
            if (status) status.innerHTML = `<span style="color:#10b981;">✅ <strong>${d.name}</strong> is a verified issuer in our registry — wallet already domain-verified on XRPL</span>`;
            if (wrap) wrap.style.borderColor = "rgba(16,185,129,.6)";
        } else if (d.status === "bithomp_verified") {
            if (status) status.innerHTML = `<span style="color:#10b981;">✅ <strong>${d.domain}</strong> is verified on Bithomp — domain ownership confirmed on XRPL</span>`;
            if (wrap) wrap.style.borderColor = "rgba(16,185,129,.6)";
        } else if (d.status === "toml_found") {
            if (status) status.innerHTML = `<span style="color:#3b82f6;">ℹ️ xrp-ledger.toml found at <strong>${d.domain}</strong> — seller's wallet must also have its XRPL Domain field set to this domain for verification to pass</span>`;
            if (wrap) wrap.style.borderColor = "rgba(59,130,246,.5)";
        } else if (d.status === "registry_listed") {
            if (status) status.innerHTML = `<span style="color:#3b82f6;">ℹ️ <strong>${d.name}</strong> is listed in our registry (not yet fully verified)</span>`;
            if (wrap) wrap.style.borderColor = "rgba(59,130,246,.5)";
        } else {
            if (status) status.innerHTML = `<span style="color:var(--text-muted);">${d.detail || `Domain set to <strong>${domain}</strong> — verified at escrow release against the seller's wallet.`}</span>`;
            if (wrap) wrap.style.borderColor = "rgba(59,130,246,.4)";
        }
    } catch(e) {
        if (status) status.innerHTML = `<span style="color:var(--text-muted);">Domain requirement set to <strong>${domain}</strong> — verified at escrow release against the seller's wallet.</span>`;
    }
}

// VC issuer search — registry issuers, + DID resolve button
let _vcTimer = null;
async function vcIssuerSearch(query, resultsId, wrapId) {
    const resultsEl = document.getElementById(resultsId);
    const statusEl  = document.getElementById("vc-status");
    if (!query || query.length < 2) {
        if (resultsEl) resultsEl.style.display = "none";
        if (statusEl) statusEl.innerHTML = "";
        return;
    }
    clearTimeout(_vcTimer);
    _vcTimer = setTimeout(async () => {
        try {
            const res = await safeFetch(`${REFEREE_URL}/nft/issuers?limit=50`);
            const d = await res.json();
            const q = query.toLowerCase();
            // Filter registry issuers by name or website (which may match a DID)
            const matches = (d.issuers || []).filter(i =>
                i.name?.toLowerCase().includes(q) || i.website?.toLowerCase().includes(q)
            );
            // Also show DID hint if query looks like a DID
            const looksLikeDid = query.startsWith("did:");

            if (!resultsEl) return;
            if (matches.length) {
                resultsEl.innerHTML = matches.slice(0,6).map(i => {
                    const domain = (i.website || "").replace(/https?:\/\//, "").replace(/\/$/, "");
                    const inferredDid = domain ? `did:web:${domain}` : "";
                    return `<div onclick="selectVcIssuer('${inferredDid}','${i.name}','${wrapId}')"
                        style="padding:8px 12px;cursor:pointer;font-size:.8rem;border-bottom:1px solid rgba(0,0,0,.06);"
                        onmouseover="this.style.background='rgba(0,102,255,.04)'" onmouseout="this.style.background=''">
                        <div style="font-weight:600;">${i.name}</div>
                        <div style="font-size:.7rem;color:var(--text-muted);font-family:monospace;">${inferredDid || "DID unknown"}</div>
                    </div>`;
                }).join("");
                resultsEl.style.display = "block";
            } else {
                resultsEl.style.display = "none";
            }
            if (statusEl) {
                const btn = looksLikeDid
                    ? `<button type="button" onclick="resolveDid('${query}','${wrapId}')" style="font-size:.72rem;font-weight:600;padding:3px 10px;border-radius:6px;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.25);color:#f59e0b;cursor:pointer;margin-top:4px;">🔍 Resolve DID</button>`
                    : `<button type="button" onclick="resolveDid('did:web:'+document.getElementById('required-vc-issuer-field').value,'${wrapId}')" style="font-size:.72rem;font-weight:600;padding:3px 10px;border-radius:6px;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.25);color:#f59e0b;cursor:pointer;margin-top:4px;">🔍 Try as did:web DID</button>`;
                statusEl.innerHTML = btn;
            }
        } catch(e) {}
    }, 280);
}

function selectVcIssuer(did, name, wrapId) {
    const input   = document.getElementById("required-vc-issuer-field");
    const results = document.getElementById("vc-results");
    const status  = document.getElementById("vc-status");
    if (input) input.value = did;
    if (results) results.style.display = "none";
    if (status) status.innerHTML = `<span style="color:#f59e0b;">✅ ${name}${did ? " · " + did : ""}</span>`;
    const wrap = document.getElementById(wrapId);
    if (wrap) wrap.style.borderColor = "rgba(245,158,11,.6)";
}

async function resolveDid(did, wrapId) {
    const status = document.getElementById("vc-status");
    if (!did || !did.startsWith("did:")) return;
    if (status) status.innerHTML = `<span style="color:var(--text-muted);">Resolving ${did}…</span>`;
    try {
        const res = await safeFetch(`https://resolver.identity.foundation/1.0/identifiers/${encodeURIComponent(did)}`);
        if (res.ok) {
            const input = document.getElementById("required-vc-issuer-field");
            if (input) input.value = did;
            if (status) status.innerHTML = `<span style="color:#f59e0b;">✅ DID resolved — issuer set to ${did}</span>`;
            const wrap = document.getElementById(wrapId);
            if (wrap) wrap.style.borderColor = "rgba(245,158,11,.6)";
        } else {
            if (status) status.innerHTML = `<span style="color:#f59e0b;">⚠️ DID not found in Universal Resolver — you can still use it, sellers will need a valid VC from this issuer.</span>`;
        }
    } catch(e) {
        if (status) status.innerHTML = `<span style="color:var(--text-muted);">Could not reach DID resolver — type the DID manually.</span>`;
    }
}

// ---------------------------------------------------------------------------
// AGENTTRUST REGISTRY SEARCH
// ---------------------------------------------------------------------------
let _ocTimer = null;
async function gleifSearch(query, resultsId, targetId) {
    const resultsEl = document.getElementById(resultsId);
    if (!query || query.length < 3) { if (resultsEl) resultsEl.style.display = "none"; return; }

    if (query.startsWith("r") && query.length > 20) {
        const target = document.getElementById(targetId);
        if (target) target.value = query;
        if (resultsEl) resultsEl.style.display = "none";
        return;
    }

    clearTimeout(_ocTimer);
    _ocTimer = setTimeout(async () => {
        try {
            const res = await safeFetch(`${REFEREE_URL}/nft/issuers?limit=50`);
            const q = query.toLowerCase();
            let items = [];
            if (res.ok) {
                const d = await res.json();
                items = (d.issuers || [])
                    .filter(i => i.name?.toLowerCase().includes(q) || i.wallet_address?.toLowerCase().includes(q) || i.category?.toLowerCase().includes(q))
                    .map(i => ({ name: i.name, wallet: i.wallet_address, category: i.category, verified: i.verified }));
            }
            if (!resultsEl) return;
            if (!items.length) { resultsEl.style.display = "none"; return; }

            resultsEl.innerHTML = items.slice(0,10).map(r => {
                const nameEsc = r.name.replace(/'/g, "\\'");
                const badge = r.verified === "verified"
                    ? `<span style="font-size:.65rem;padding:1px 6px;border-radius:10px;background:rgba(16,185,129,.15);color:#10b981;border:1px solid rgba(16,185,129,.25);">✓ AgentTrust verified${r.category ? " · " + r.category : ""}</span>`
                    : `<span style="font-size:.65rem;padding:1px 6px;border-radius:10px;background:rgba(99,102,241,.1);color:#818cf8;border:1px solid rgba(99,102,241,.2);">◎ Public record${r.category ? " · " + r.category : ""}</span>`;
                return `<div onclick="selectOcResult('${r.wallet||""}','${nameEsc}','${targetId}','${resultsId}',${r.wallet ? `'${r.wallet}'` : 'null'})"
                     style="padding:8px 12px;cursor:pointer;font-size:.8rem;border-bottom:1px solid rgba(0,0,0,.06);display:flex;flex-direction:column;gap:3px;"
                     onmouseover="this.style.background='rgba(0,102,255,.04)'" onmouseout="this.style.background=''">
                    <div style="font-weight:600;color:var(--text);">${r.name}</div>
                    <div>${badge}</div>
                </div>`;
            }).join("");
            resultsEl.style.display = "block";
        } catch(e) { if (resultsEl) resultsEl.style.display = "none"; }
    }, 350);
}

async function selectOcResult(companyRef, name, targetId, resultsId, knownWallet) {
    const resultsEl = document.getElementById(resultsId);
    if (resultsEl) resultsEl.style.display = "none";
    const searchInput = resultsEl ? resultsEl.previousElementSibling : null;
    if (searchInput) searchInput.value = name;

    const target = document.getElementById(targetId);
    const statusId = resultsId + "-status";
    let statusEl = document.getElementById(statusId);
    if (!statusEl && resultsEl) {
        statusEl = document.createElement("div");
        statusEl.id = statusId;
        statusEl.style.cssText = "font-size:.72rem;color:#10b981;margin-top:.3rem;";
        resultsEl.parentNode.appendChild(statusEl);
    }

    if (knownWallet) {
        if (target) target.value = knownWallet;
        if (statusEl) statusEl.textContent = "✅ AgentTrust verified issuer · XRPL wallet set";
        return;
    }

    // Not in registry — prompt manual entry
    if (target) target.value = "";
    if (statusEl) {
        const subject = encodeURIComponent(`${name} — join the AgentTrust Trusted Issuer Registry`);
        const body = encodeURIComponent(
            `Hi,\n\nI'm setting up a payment escrow on AgentTrust (https://agenttrustxrpl.com) and would like to require proof of a ${name}-issued NFT.\n\n` +
            `To make this possible, ${name} would need to register its XRPL wallet address in the AgentTrust Trusted Issuer Registry — it only takes a few minutes:\n\n` +
            `https://agenttrustxrpl.com/marketplace#issuers\n\n` +
            `Once registered, buyers anywhere on AgentTrust can verify your NFTs automatically, and your wallet will be discoverable by name.\n\nThanks`
        );
        statusEl.innerHTML = `
            <span style="color:#f59e0b;">⚠️ Not in the AgentTrust registry — no XRPL wallet on record.</span>
            <div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap;">
                <a href="mailto:?subject=${subject}&body=${body}" target="_blank"
                    style="font-size:.72rem;font-weight:700;padding:4px 10px;border-radius:6px;background:rgba(245,158,11,.15);color:#f59e0b;border:1px solid rgba(245,158,11,.3);text-decoration:none;white-space:nowrap;">
                    ✉️ Invite ${name} to register
                </a>
            </div>
            <div style="margin-top:6px;font-size:.72rem;color:var(--text-muted);">Or paste their XRPL wallet address if you already know it:</div>
            <input type="text" placeholder="rXXX… issuer wallet address"
                style="margin-top:4px;width:100%;font-size:.78rem;padding:5px 8px;border-radius:6px;background:#fff;border:1px solid rgba(245,158,11,.4);color:var(--text);"
                oninput="document.getElementById('${targetId}').value=this.value.trim()">
            <span style="font-size:.68rem;color:var(--text-muted);">Leave blank to skip NFT issuer verification.</span>`;
    }
}
