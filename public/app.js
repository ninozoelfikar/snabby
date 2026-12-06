(() => {
  const i18n = window.snabbyI18n;
  const t = (key, vars) => i18n.t(key, vars);
  const BASE_PATH = location.pathname.replace(/\/[^/]*$/, '');
  const apiUrl = (p) => `${BASE_PATH}${p}`;

  const state = {
    deviceId: getOrCreateDeviceId(),
    deviceName: getOrCreateDeviceName(),
    deviceType: detectDeviceType(),
    ws: null,
    wsConnected: false,
    reconnectTimer: null,
    pingTimer: null,
    peers: [],
    selectedTargetId: 'broadcast',
    stagedFiles: [],
    pendingBatches: new Map(),
    activeTransfers: new Map(),
    activeXhrs: new Map(),
    incomingOffer: null,
    latestIncomingText: null,
    trustedDevices: [],
    history: [],
    historyFilter: 'all',
    network: null,
    pinEnabled: false,
    autoAccept: localStorage.getItem('snabby_auto_accept') === '1',
    autoDownload: localStorage.getItem('snabby_auto_download') !== '0',
    downloadQueue: [],
    downloadingNext: false,
  };

  const els = {
    pinGate: document.getElementById('pin-gate'),
    appShell: document.getElementById('app-shell'),
    pinVerifyForm: document.getElementById('pin-verify-form'),
    pinVerifyInput: document.getElementById('pin-verify-input'),
    pinVerifyError: document.getElementById('pin-verify-error'),
    navItems: document.querySelectorAll('[data-view]'),
    views: document.querySelectorAll('.view'),
    connDot: document.getElementById('conn-dot'),
    connLabel: document.getElementById('conn-label'),
    sidebarDeviceName: document.getElementById('sidebar-device-name'),
    sidebarLanUrl: document.getElementById('sidebar-lan-url'),
    peerCountLabel: document.getElementById('peer-count-label'),
    peersList: document.getElementById('peers-list'),
    selectedTargetPill: document.getElementById('selected-target-pill'),
    dropzone: document.getElementById('dropzone'),
    fileInput: document.getElementById('file-input'),
    stagedFilesWrap: document.getElementById('staged-files-wrap'),
    stagedSummary: document.getElementById('staged-summary'),
    stagedList: document.getElementById('staged-list'),
    btnClearStaged: document.getElementById('btn-clear-staged'),
    btnSendFiles: document.getElementById('btn-send-files'),
    btnSendFilesLabel: document.getElementById('btn-send-files-label'),
    textSendForm: document.getElementById('text-send-form'),
    quickTextInput: document.getElementById('quick-text-input'),
    activeTransfersPanel: document.getElementById('active-transfers-panel'),
    activeTransfersList: document.getElementById('active-transfers-list'),
    btnClearDoneTransfers: document.getElementById('btn-clear-done-transfers'),
    incomingTextPanel: document.getElementById('incoming-text-panel'),
    incomingTextSender: document.getElementById('incoming-text-sender'),
    incomingTextBody: document.getElementById('incoming-text-body'),
    btnCloseIncomingText: document.getElementById('btn-close-incoming-text'),
    btnCopyIncomingText: document.getElementById('btn-copy-incoming-text'),
    btnOpenIncomingLink: document.getElementById('btn-open-incoming-link'),
    btnGeneratePairQr: document.getElementById('btn-generate-pair-qr'),
    btnDownloadApk: document.getElementById('btn-download-apk'),
    toggleRequireTrusted: document.getElementById('toggle-require-trusted'),
    trustedDevicesList: document.getElementById('trusted-devices-list'),
    storageUsageBadge: document.getElementById('storage-usage-badge'),
    retentionSelect: document.getElementById('retention-select'),
    btnRunCleanup: document.getElementById('btn-run-cleanup'),
    navHistoryCount: document.getElementById('nav-history-count'),
    historyLoading: document.getElementById('history-loading'),
    historyError: document.getElementById('history-error'),
    historyEmpty: document.getElementById('history-empty'),
    historyList: document.getElementById('history-list'),
    filterTabs: document.querySelectorAll('.filter-tab'),
    btnClearHistory: document.getElementById('btn-clear-history'),
    connectQrSvg: document.getElementById('connect-qr-svg'),
    connectPrimaryUrl: document.getElementById('connect-primary-url'),
    extraUrlsWrap: document.getElementById('extra-urls-wrap'),
    btnCopyUrl: document.getElementById('btn-copy-url'),
    deviceNameForm: document.getElementById('device-name-form'),
    deviceNameInput: document.getElementById('device-name-input'),
    toggleAutoAccept: document.getElementById('toggle-auto-accept'),
    toggleAutoDownload: document.getElementById('toggle-auto-download'),
    pinStatusBadge: document.getElementById('pin-status-badge'),
    pinSettingsForm: document.getElementById('pin-settings-form'),
    pinSetInput: document.getElementById('pin-set-input'),
    btnDisablePin: document.getElementById('btn-disable-pin'),
    incomingDialog: document.getElementById('incoming-dialog'),
    incomingSender: document.getElementById('incoming-sender'),
    incomingFileList: document.getElementById('incoming-file-list'),
    btnAcceptIncoming: document.getElementById('btn-accept-incoming'),
    btnRejectIncoming: document.getElementById('btn-reject-incoming'),
    qrDialog: document.getElementById('qr-dialog'),
    modalQrSvg: document.getElementById('modal-qr-svg'),
    modalQrUrl: document.getElementById('modal-qr-url'),
    btnOpenQr: document.getElementById('btn-open-qr'),
    btnMobileQr: document.getElementById('btn-mobile-qr'),
    btnCloseQr: document.getElementById('btn-close-qr'),
    btnModalCopyUrl: document.getElementById('btn-modal-copy-url'),
    btnThemeToggle: document.getElementById('btn-theme-toggle'),
    btnMobileTheme: document.getElementById('btn-mobile-theme'),
    btnLangToggle: document.getElementById('btn-lang-toggle'),
    btnMobileLang: document.getElementById('btn-mobile-lang'),
    iconMoon: document.getElementById('icon-moon'),
    iconSun: document.getElementById('icon-sun'),
    btnRefreshPeers: document.getElementById('btn-refresh-peers'),
    toastContainer: document.getElementById('toast-container'),
  };

  function getOrCreateDeviceId() {
    let id = localStorage.getItem('snabby_device_id');
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : `dev-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      localStorage.setItem('snabby_device_id', id);
    }
    return id;
  }

  function detectDeviceType() {
    const ua = navigator.userAgent || '';
    if (/iPad|Tablet/i.test(ua)) return 'tablet';
    if (/Android|iPhone|iPod|Mobile/i.test(ua)) return 'phone';
    return 'desktop';
  }

  function getOrCreateDeviceName() {
    const saved = localStorage.getItem('snabby_device_name');
    if (saved) return saved;
    const ua = navigator.userAgent || '';
    let label = 'Desktop';
    if (/Android/i.test(ua)) label = 'Android';
    else if (/iPhone/i.test(ua)) label = 'iPhone';
    else if (/iPad/i.test(ua)) label = 'iPad';
    else if (/Windows/i.test(ua)) label = 'Windows PC';
    else if (/Mac OS X/i.test(ua)) label = 'Mac';
    else if (/Linux/i.test(ua)) label = 'Linux PC';
    const suffix = Math.floor(10 + Math.random() * 89);
    const name = `${label} ${suffix}`;
    localStorage.setItem('snabby_device_name', name);
    return name;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatTime(ts) {
    if (!ts) return '';
    const locale = i18n.getLang() === 'en' ? 'en-US' : 'id-ID';
    return new Date(ts).toLocaleString(locale, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function showToast(message, isError = false) {
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = message;
    els.toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  async function copyText(text, successMsg = t('toast_copied')) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast(successMsg);
    } catch {
      showToast(t('toast_copy_fail'), true);
    }
  }

  function syncThemeIcons() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    els.iconMoon.classList.toggle('hidden', isDark);
    els.iconSun.classList.toggle('hidden', !isDark);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', isDark ? '#151226' : '#fff4dc');
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('snabby_theme', next);
    syncThemeIcons();
  }

  function switchView(viewName) {
    els.views.forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
    els.navItems.forEach((btn) => {
      const active = btn.dataset.view === viewName;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    if (viewName === 'history') loadHistory();
  }

  function deviceIconSvg(type) {
    if (type === 'broadcast') {
      return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49"/></svg>';
    }
    if (type === 'phone') {
      return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';
    }
    if (type === 'tablet') {
      return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>';
    }
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>';
  }

  function renderPeers() {
    const others = state.peers.filter((p) => p.id !== state.deviceId);
    if (state.selectedTargetId !== 'broadcast' && !others.some((p) => p.id === state.selectedTargetId)) {
      state.selectedTargetId = 'broadcast';
    }

    const totalOnline = Math.max(1, state.peers.length);
    els.peerCountLabel.textContent = t('peer_count', { n: totalOnline });

    const cards = [
      {
        id: 'broadcast',
        name: t('broadcast_name'),
        meta: t('broadcast_meta'),
        type: 'broadcast',
      },
      ...others.map((p) => ({
        id: p.id,
        name: p.name,
        meta: t('peer_connected_ip', { ip: p.ip }),
        type: p.type,
      })),
    ];

    els.peersList.innerHTML = cards
      .map((c) => {
        const selected = state.selectedTargetId === c.id;
        return `
          <button type="button" class="peer-card${selected ? ' selected' : ''}" role="radio" aria-checked="${selected}" data-peer-id="${escapeHtml(c.id)}">
            <span class="peer-icon" aria-hidden="true">${deviceIconSvg(c.type)}</span>
            <span class="peer-info">
              <div class="peer-name">${escapeHtml(c.name)}</div>
              <div class="peer-meta">${escapeHtml(c.meta)}</div>
            </span>
            <span class="peer-check" aria-hidden="true"></span>
          </button>
        `;
      })
      .join('');

    const currentTarget = cards.find((c) => c.id === state.selectedTargetId) || cards[0];
    els.selectedTargetPill.textContent = t('target_prefix', { name: currentTarget.name });
  }

  function renderStagedFiles() {
    if (state.stagedFiles.length === 0) {
      els.stagedFilesWrap.classList.add('hidden');
      return;
    }
    els.stagedFilesWrap.classList.remove('hidden');
    const totalBytes = state.stagedFiles.reduce((acc, f) => acc + f.size, 0);
    els.stagedSummary.textContent = t('staged_summary', {
      n: state.stagedFiles.length,
      size: formatBytes(totalBytes),
    });
    els.stagedList.innerHTML = state.stagedFiles
      .map(
        (f, idx) => `
          <li class="staged-item">
            <span class="staged-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
            <span class="staged-size">${formatBytes(f.size)}</span>
            <button type="button" class="btn btn-icon btn-icon-sm danger" data-remove-staged="${idx}" aria-label="${escapeHtml(t('aria_delete'))} ${escapeHtml(f.name)}" title="${escapeHtml(t('aria_delete'))}">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </li>
        `
      )
      .join('');
  }

  function statusIconSvg(status) {
    if (status === 'completed' || status === 'accepted') {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
    }
    if (status === 'failed' || status === 'rejected' || status === 'cancelled') {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    }
    if (status === 'uploading') {
      return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="17 11 12 6 7 11"/><line x1="12" y1="6" x2="12" y2="18"/></svg>';
    }
    return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>';
  }

  function statusLabel(status) {
    return t(`status_${status}`);
  }

  function renderActiveTransfers() {
    const items = Array.from(state.activeTransfers.values());
    if (items.length === 0) {
      els.activeTransfersPanel.classList.add('hidden');
      return;
    }
    els.activeTransfersPanel.classList.remove('hidden');
    els.activeTransfersList.innerHTML = items
      .map((item) => {
        const isDone = item.status === 'completed';
        const isCancelled = item.status === 'cancelled';
        const speedText = !isDone && !isCancelled && item.speedBps > 0 ? ` (${formatBytes(item.speedBps)}/${t('unit_sec')})` : '';
        const doneText = t('status_completed');
        const statusMarkup = isDone
          ? `<span class="status-inline done" aria-label="${escapeHtml(doneText)}" title="${escapeHtml(doneText)}">${statusIconSvg('completed')}<span class="hide-mobile">${escapeHtml(doneText)}</span></span>`
          : isCancelled
            ? `<span class="status-inline">${escapeHtml(t('status_cancelled'))}</span>`
            : `<div class="transfer-row-actions"><span>${escapeHtml(`${item.percent}%${speedText}`)}</span><button type="button" class="btn btn-icon btn-icon-sm danger" data-cancel-transfer="${escapeHtml(item.id)}" aria-label="${escapeHtml(t('btn_cancel_transfer'))}" title="${escapeHtml(t('btn_cancel_transfer'))}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>`;
        return `
          <div class="transfer-row">
            <div class="transfer-row-top">
              <div class="transfer-title" title="${escapeHtml(item.filename)}">${escapeHtml(item.filename)}</div>
              <div class="transfer-stats">${statusMarkup}</div>
            </div>
            <div class="progress-track">
              <div class="progress-fill${isDone ? ' done' : ''}" style="width:${item.percent}%"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderHistory() {
    const filtered = state.history.filter((item) => {
      if (state.historyFilter === 'all') return true;
      return item.kind === state.historyFilter;
    });

    if (state.history.length > 0) {
      els.navHistoryCount.textContent = String(state.history.length);
      els.navHistoryCount.classList.remove('hidden');
    } else {
      els.navHistoryCount.classList.add('hidden');
    }

    els.historyEmpty.classList.toggle('hidden', filtered.length > 0);
    if (filtered.length === 0) {
      els.historyList.innerHTML = '';
      return;
    }

    els.historyList.innerHTML = filtered
      .map((item) => {
        const isFile = item.kind === 'file';
        const isDone = item.status === 'completed';
        const sLabel = statusLabel(item.status);
        const actionBtn = isFile
          ? isDone
            ? `<a href="${apiUrl(`/api/transfers/${encodeURIComponent(item.id)}/download`)}" class="btn btn-icon" aria-label="${escapeHtml(t('aria_download'))} ${escapeHtml(item.filename)}" title="${escapeHtml(t('aria_download'))}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></a>`
            : ''
          : `<button type="button" class="btn btn-icon" data-copy-text="${escapeHtml(item.text_content || '')}" aria-label="${escapeHtml(t('aria_copy_text'))}" title="${escapeHtml(t('aria_copy_text'))}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>`;

        const isImage = isFile && isDone && /^image\/(png|jpeg|webp|gif)$/i.test(item.mime_type || '');
        const thumbMarkup = isImage
          ? `<img class="history-thumb" src="${apiUrl(`/api/transfers/${encodeURIComponent(item.id)}/preview`)}" alt="${escapeHtml(item.filename)}" loading="lazy" />`
          : '';

        return `
          <article class="history-item">
            <div class="history-main${isImage ? ' history-item-with-thumb' : ''}">
              ${thumbMarkup}
              <div>
                <div class="history-name" title="${escapeHtml(isFile ? item.filename : t('text_item_title'))}">${escapeHtml(isFile ? item.filename : t('text_item_title'))}</div>
                ${!isFile ? `<div class="history-text-preview">${escapeHtml(item.text_content || '')}</div>` : ''}
                <div class="history-meta">
                  <span>${escapeHtml(t('meta_from_to', { from: item.sender_name, to: item.receiver_name }))}</span>
                  <span>${formatBytes(item.size_bytes)}</span>
                  <span>${formatTime(item.created_at)}</span>
                  <span class="status-pill ${escapeHtml(item.status)}" aria-label="${escapeHtml(sLabel)}" title="${escapeHtml(sLabel)}">${statusIconSvg(item.status)}<span class="hide-mobile">${escapeHtml(sLabel)}</span></span>
                </div>
              </div>
            </div>
            <div class="history-actions">
              ${actionBtn}
              <button type="button" class="btn btn-icon danger" data-remove-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(t('aria_delete'))}" title="${escapeHtml(t('aria_delete'))}">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function renderExtraUrls() {
    if (!state.network?.addresses || state.network.addresses.length <= 1) return;
    els.extraUrlsWrap.classList.remove('hidden');
    els.extraUrlsWrap.textContent = t('extra_urls_prefix', {
      urls: state.network.addresses
        .slice(1)
        .map((a) => a.url)
        .join(', '),
    });
  }

  async function loadNetwork() {
    try {
      const res = await fetch(apiUrl('/api/network'));
      if (!res.ok) return;
      const data = await res.json();
      state.network = data;
      els.sidebarLanUrl.textContent = data.primaryUrl;
      els.connectPrimaryUrl.textContent = data.primaryUrl;
      els.modalQrUrl.textContent = data.primaryUrl;
      els.connectQrSvg.innerHTML = data.qrSvg;
      els.modalQrSvg.innerHTML = data.qrSvg;
      updatePinUi(data.pinEnabled);
      if (els.toggleRequireTrusted) els.toggleRequireTrusted.checked = Boolean(data.requireTrusted);
      if (els.retentionSelect) els.retentionSelect.value = String(data.retentionDays ?? 14);
      if (els.storageUsageBadge) els.storageUsageBadge.textContent = formatBytes(data.storageBytes || 0);
      if (els.btnDownloadApk) {
        els.btnDownloadApk.classList.toggle('hidden', !data.apk?.available);
      }
      renderExtraUrls();
      loadTrustedDevices();
    } catch {
      els.sidebarLanUrl.textContent = location.origin;
    }
  }

  function updatePinUi(enabled) {
    state.pinEnabled = Boolean(enabled);
    els.pinStatusBadge.textContent = enabled ? t('pin_on') : t('pin_off');
    els.pinStatusBadge.classList.toggle('completed', enabled);
    els.btnDisablePin.classList.toggle('hidden', !enabled);
  }

  async function loadHistory() {
    els.historyLoading.classList.remove('hidden');
    els.historyError.classList.add('hidden');
    try {
      const res = await fetch(apiUrl('/api/transfers'));
      if (!res.ok) throw new Error('Failed to load history');
      const data = await res.json();
      state.history = data.transfers || [];
      renderHistory();
    } catch (err) {
      els.historyError.textContent = err.message;
      els.historyError.classList.remove('hidden');
    } finally {
      els.historyLoading.classList.add('hidden');
    }
  }

  const INLINE_BUFFER_MAX_BYTES = 50 * 1024 * 1024;
  const STAGE_SNAPSHOT_MAX_BYTES = 25 * 1024 * 1024;
  const STAGE_SNAPSHOT_TOTAL_MAX = 100 * 1024 * 1024;

  function snapshotStagedFile(file) {
    if (!file || file._snabbyBufferPromise || file.size > STAGE_SNAPSHOT_MAX_BYTES) return;
    let bufferedBytes = 0;
    for (const f of state.stagedFiles) {
      if (f._snabbyBuffer) bufferedBytes += f._snabbyBuffer.byteLength;
    }
    if (bufferedBytes + file.size > STAGE_SNAPSHOT_TOTAL_MAX) return;
    file._snabbyBufferPromise = file
      .arrayBuffer()
      .then((buf) => {
        file._snabbyBuffer = buf;
        return buf;
      })
      .catch(() => null);
  }

  async function resolveUploadBody(file) {
    if (file._snabbyBuffer) return file._snabbyBuffer;
    if (file._snabbyBufferPromise) {
      const buf = await file._snabbyBufferPromise;
      if (buf) return buf;
    }
    if (file.size <= INLINE_BUFFER_MAX_BYTES && typeof file.arrayBuffer === 'function') {
      try {
        return await file.arrayBuffer();
      } catch {
        throw new Error('Gagal membaca file dari perangkat (coba pilih ulang file)');
      }
    }
    return file;
  }

  function sendUploadAttempt(transferId, file, bodyPayload) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const startedAt = Date.now();
      xhr.open('POST', apiUrl(`/api/transfers/${encodeURIComponent(transferId)}/upload`));
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      state.activeXhrs.set(transferId, xhr);

      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        const elapsed = Math.max(0.05, (Date.now() - startedAt) / 1000);
        const speedBps = Math.round(ev.loaded / elapsed);
        const percent = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        state.activeTransfers.set(transferId, {
          id: transferId,
          filename: file.name,
          percent,
          speedBps,
          status: 'uploading',
        });
        renderActiveTransfers();
      };

      xhr.onload = () => {
        state.activeXhrs.delete(transferId);
        if (xhr.status >= 200 && xhr.status < 300) {
          state.activeTransfers.set(transferId, {
            id: transferId,
            filename: file.name,
            percent: 100,
            speedBps: 0,
            status: 'completed',
          });
          renderActiveTransfers();
          resolve();
        } else {
          let errMsg = `Upload failed (${xhr.status})`;
          try {
            const parsed = JSON.parse(xhr.responseText);
            if (parsed?.error) errMsg = parsed.error;
          } catch {}
          reject(new Error(errMsg));
        }
      };

      xhr.onerror = () => {
        state.activeXhrs.delete(transferId);
        const err = new Error('Network disconnected');
        err.retryable = true;
        reject(err);
      };
      xhr.onabort = () => {
        state.activeXhrs.delete(transferId);
        reject(new Error(t('toast_transfer_cancelled')));
      };
      xhr.send(bodyPayload);
    });
  }

  async function uploadFileWithProgress(transferId, file) {
    const bodyPayload = await resolveUploadBody(file);
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await sendUploadAttempt(transferId, file, bodyPayload);
        return;
      } catch (err) {
        lastErr = err;
        if (!err.retryable || attempt === 3) break;
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    }
    throw lastErr;
  }

  async function startBatchUpload(batchId) {
    const queue = state.pendingBatches.get(batchId);
    if (!queue) return;
    state.pendingBatches.delete(batchId);

    for (const item of queue) {
      try {
        await uploadFileWithProgress(item.id, item.file);
      } catch (err) {
        showToast(`${item.file.name}: ${err.message}`, true);
      }
    }
    showToast(t('toast_all_sent'));
    loadHistory();
  }

  async function sendStagedFiles() {
    if (state.stagedFiles.length === 0) return;
    const filesToSend = [...state.stagedFiles];
    const targetPeer = state.peers.find((p) => p.id === state.selectedTargetId);
    const receiverId = targetPeer ? targetPeer.id : 'broadcast';
    const receiverName = targetPeer ? targetPeer.name : t('broadcast_short');

    els.btnSendFiles.disabled = true;
    els.btnSendFilesLabel.textContent = t('btn_preparing');

    try {
      const res = await fetch(apiUrl('/api/transfers/init'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'file',
          senderId: state.deviceId,
          senderName: state.deviceName,
          receiverId,
          receiverName,
          files: filesToSend.map((f) => ({ name: f.name, size: f.size, type: f.type })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Transfer failed');

      const queue = data.transfers.map((rec, idx) => ({ id: rec.id, file: filesToSend[idx] }));
      state.pendingBatches.set(data.batchId, queue);
      state.stagedFiles = [];
      renderStagedFiles();

      if (data.autoAccepted) {
        await startBatchUpload(data.batchId);
      } else {
        showToast(t('toast_waiting_accept', { name: receiverName }));
      }
    } catch (err) {
      showToast(err.message, true);
    } finally {
      els.btnSendFiles.disabled = false;
      els.btnSendFilesLabel.textContent = t('btn_send_now');
    }
  }

  function respondIncoming(accepted) {
    if (!state.incomingOffer || !state.ws) return;
    const offer = state.incomingOffer;
    state.incomingOffer = null;
    if (els.incomingDialog.open) els.incomingDialog.close();
    state.ws.send(
      JSON.stringify({
        type: 'transfer:respond',
        batchId: offer.batchId,
        senderId: offer.senderId,
        accepted,
        transferIds: offer.files.map((f) => f.id),
      })
    );
    showToast(accepted ? t('toast_accepting') : t('toast_rejected_by_you'));
  }

  function processDownloadQueue() {
    if (state.downloadingNext || state.downloadQueue.length === 0) return;
    state.downloadingNext = true;
    const item = state.downloadQueue.shift();
    const a = document.createElement('a');
    a.href = apiUrl(`/api/transfers/${encodeURIComponent(item.id)}/download`);
    a.download = item.filename || '';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => {
      state.downloadingNext = false;
      processDownloadQueue();
    }, 450);
  }

  function triggerDownload(transferId, filename = '') {
    state.downloadQueue.push({ id: transferId, filename });
    processDownloadQueue();
  }

  function syncConnectionLabel() {
    els.connLabel.textContent = state.wsConnected ? t('conn_online') : t('conn_reconnecting');
  }

  function connectWs() {
    if (state.ws && state.ws.readyState <= 1) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}${BASE_PATH}/ws`);
    state.ws = ws;

    ws.onopen = () => {
      state.wsConnected = true;
      els.connDot.className = 'status-dot online';
      els.connLabel.textContent = t('conn_online');
      ws.send(
        JSON.stringify({
          type: 'register',
          id: state.deviceId,
          name: state.deviceName,
          deviceType: state.deviceType,
        })
      );
      clearInterval(state.pingTimer);
      state.pingTimer = setInterval(() => {
        if (state.ws && state.ws.readyState === 1) {
          try {
            state.ws.send(JSON.stringify({ type: 'ping' }));
          } catch {}
        }
      }, 20000);
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (msg.type === 'registered' || msg.type === 'peers:update') {
        state.peers = msg.peers || [];
        renderPeers();
        return;
      }

      if (msg.type === 'transfer:offer') {
        if (state.autoAccept) {
          state.incomingOffer = msg;
          respondIncoming(true);
          return;
        }
        state.incomingOffer = msg;
        const total = msg.files.reduce((sum, f) => sum + (f.size_bytes || 0), 0);
        els.incomingSender.textContent = t('modal_incoming_sender', {
          sender: msg.senderName,
          n: msg.files.length,
          size: formatBytes(total),
        });
        els.incomingFileList.innerHTML = msg.files
          .map((f) => `<li><span>${escapeHtml(f.filename)}</span><span>${formatBytes(f.size_bytes)}</span></li>`)
          .join('');
        els.incomingDialog.showModal();
        return;
      }

      if (msg.type === 'transfer:response') {
        if (msg.accepted) {
          startBatchUpload(msg.batchId);
        } else {
          state.pendingBatches.delete(msg.batchId);
          showToast(t('toast_rejected_by_peer'), true);
          loadHistory();
        }
        return;
      }

      if (msg.type === 'transfer:progress') {
        state.activeTransfers.set(msg.id, {
          id: msg.id,
          filename: msg.filename,
          percent: msg.percent,
          speedBps: msg.speedBps,
          status: 'uploading',
        });
        renderActiveTransfers();
        return;
      }

      if (msg.type === 'transfer:completed') {
        const rec = msg.transfer;
        state.activeTransfers.set(rec.id, {
          id: rec.id,
          filename: rec.filename,
          percent: 100,
          speedBps: 0,
          status: 'completed',
        });
        renderActiveTransfers();
        loadHistory();
        if (rec.sender_id !== state.deviceId && (rec.receiver_id === state.deviceId || rec.receiver_id === 'broadcast')) {
          if (state.autoDownload) {
            showToast(t('toast_auto_downloading', { name: rec.filename }));
            triggerDownload(rec.id, rec.filename);
          } else {
            showToast(t('toast_file_received', { name: rec.filename }));
          }
        }
        return;
      }

      if (msg.type === 'transfer:text') {
        loadHistory();
        if (msg.transfer.sender_id !== state.deviceId) {
          showToast(t('toast_text_received', { name: msg.transfer.sender_name }));
          showIncomingTextCard(msg.transfer);
        }
        return;
      }

      if (msg.type === 'transfer:cancelled') {
        const cur = state.activeTransfers.get(msg.id);
        if (cur) {
          cur.status = 'cancelled';
          renderActiveTransfers();
        }
        loadHistory();
        return;
      }

      if (msg.type === 'devices:updated') {
        loadTrustedDevices();
        return;
      }

      if (msg.type === 'transfer:deleted' || msg.type === 'transfer:cleared') {
        loadHistory();
        return;
      }

      if (msg.type === 'security:pin-changed') {
        updatePinUi(msg.pinEnabled);
      }
    };

    ws.onclose = () => {
      state.wsConnected = false;
      clearInterval(state.pingTimer);
      els.connDot.className = 'status-dot offline';
      els.connLabel.textContent = t('conn_reconnecting');
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = setTimeout(connectWs, 2500);
    };
  }

  function ensureWsAlive() {
    if (!state.ws || state.ws.readyState > 1) {
      connectWs();
      return;
    }
    if (state.ws.readyState === 1) {
      try {
        state.ws.send(JSON.stringify({ type: 'ping' }));
      } catch {
        try {
          state.ws.close();
        } catch {}
        connectWs();
      }
    }
  }

  function showIncomingTextCard(transfer) {
    if (!els.incomingTextPanel || !transfer) return;
    state.latestIncomingText = transfer.text_content || '';
    els.incomingTextSender.textContent = t('toast_text_received', { name: transfer.sender_name || 'Perangkat' });
    els.incomingTextBody.textContent = state.latestIncomingText;
    const trimmed = state.latestIncomingText.trim();
    const isLink = /^https?:\/\/[^\s]+$/i.test(trimmed);
    if (isLink) {
      els.btnOpenIncomingLink.href = trimmed;
      els.btnOpenIncomingLink.classList.remove('hidden');
    } else {
      els.btnOpenIncomingLink.classList.add('hidden');
    }
    els.incomingTextPanel.classList.remove('hidden');
  }

  async function cancelTransfer(id) {
    const xhr = state.activeXhrs.get(id);
    if (xhr) {
      try {
        xhr.abort();
      } catch {}
      state.activeXhrs.delete(id);
    }
    try {
      await fetch(apiUrl(`/api/transfers/${encodeURIComponent(id)}/cancel`), { method: 'POST' });
    } catch {}
    const cur = state.activeTransfers.get(id);
    if (cur) {
      cur.status = 'cancelled';
      renderActiveTransfers();
    }
    showToast(t('toast_transfer_cancelled'));
    loadHistory();
  }

  function renderTrustedDevices() {
    if (!els.trustedDevicesList) return;
    if (!state.trustedDevices || state.trustedDevices.length === 0) {
      els.trustedDevicesList.innerHTML = `<div class="trusted-meta">${escapeHtml(t('trusted_empty'))}</div>`;
      return;
    }
    els.trustedDevicesList.innerHTML = state.trustedDevices
      .map(
        (d) => `
          <div class="trusted-item">
            <div>
              <div class="trusted-name">${escapeHtml(d.name)}</div>
              <div class="trusted-meta">${escapeHtml(d.last_ip || '-')} • ${formatTime(d.last_seen_at)}</div>
            </div>
            <button type="button" class="btn btn-icon danger" data-revoke-device="${escapeHtml(d.id)}" aria-label="${escapeHtml(t('aria_delete'))}" title="${escapeHtml(t('aria_delete'))}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
            </button>
          </div>
        `
      )
      .join('');
  }

  async function loadTrustedDevices() {
    try {
      const res = await fetch(apiUrl('/api/devices'));
      if (!res.ok) return;
      const data = await res.json();
      state.trustedDevices = data.devices || [];
      renderTrustedDevices();
    } catch {}
  }

  function refreshAllDynamicText() {
    syncConnectionLabel();
    renderPeers();
    renderStagedFiles();
    renderActiveTransfers();
    renderHistory();
    renderExtraUrls();
    renderTrustedDevices();
    updatePinUi(state.pinEnabled);
  }

  function bindEvents() {
    els.navItems.forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    document.querySelectorAll('[data-jump-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.jumpView));
    });

    els.btnThemeToggle.addEventListener('click', toggleTheme);
    els.btnMobileTheme.addEventListener('click', toggleTheme);

    els.btnLangToggle.addEventListener('click', () => i18n.toggleLang());
    els.btnMobileLang.addEventListener('click', () => i18n.toggleLang());
    window.addEventListener('snabby:lang-changed', refreshAllDynamicText);

    const openQr = () => els.qrDialog.showModal();
    els.btnOpenQr.addEventListener('click', openQr);
    els.btnMobileQr.addEventListener('click', openQr);
    els.btnCloseQr.addEventListener('click', () => els.qrDialog.close());
    els.qrDialog.addEventListener('click', (e) => {
      if (e.target === els.qrDialog) els.qrDialog.close();
    });

    els.btnCopyUrl.addEventListener('click', () => {
      if (state.network?.primaryUrl) copyText(state.network.primaryUrl, t('toast_url_copied'));
    });
    els.btnModalCopyUrl.addEventListener('click', () => {
      if (state.network?.primaryUrl) copyText(state.network.primaryUrl, t('toast_url_copied'));
    });

    els.peersList.addEventListener('click', (e) => {
      const card = e.target.closest('[data-peer-id]');
      if (!card) return;
      state.selectedTargetId = card.dataset.peerId;
      renderPeers();
    });

    els.btnRefreshPeers.addEventListener('click', () => {
      if (state.ws && state.ws.readyState === 1) {
        state.ws.send(
          JSON.stringify({
            type: 'register',
            id: state.deviceId,
            name: state.deviceName,
            deviceType: state.deviceType,
          })
        );
        showToast(t('toast_peers_refreshed'));
      }
    });

    els.dropzone.addEventListener('click', () => els.fileInput.click());
    els.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        els.fileInput.click();
      }
    });

    els.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      els.dropzone.classList.add('dragover');
    });
    els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('dragover'));
    els.dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      els.dropzone.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) {
        const dropped = Array.from(e.dataTransfer.files);
        dropped.forEach(snapshotStagedFile);
        state.stagedFiles.push(...dropped);
        renderStagedFiles();
      }
    });

    els.fileInput.addEventListener('change', () => {
      if (els.fileInput.files?.length) {
        const picked = Array.from(els.fileInput.files);
        picked.forEach(snapshotStagedFile);
        state.stagedFiles.push(...picked);
        els.fileInput.value = '';
        renderStagedFiles();
      }
    });

    els.stagedList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-staged]');
      if (!btn) return;
      state.stagedFiles.splice(Number(btn.dataset.removeStaged), 1);
      renderStagedFiles();
    });

    els.btnClearStaged.addEventListener('click', () => {
      state.stagedFiles = [];
      renderStagedFiles();
    });

    els.btnSendFiles.addEventListener('click', sendStagedFiles);

    els.textSendForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = els.quickTextInput.value.trim();
      if (!text) {
        showToast(t('toast_text_empty'), true);
        return;
      }
      const targetPeer = state.peers.find((p) => p.id === state.selectedTargetId);
      try {
        const res = await fetch(apiUrl('/api/transfers/init'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'text',
            text,
            senderId: state.deviceId,
            senderName: state.deviceName,
            receiverId: targetPeer ? targetPeer.id : 'broadcast',
            receiverName: targetPeer ? targetPeer.name : t('broadcast_short'),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed');
        els.quickTextInput.value = '';
        showToast(t('toast_text_sent'));
        loadHistory();
      } catch (err) {
        showToast(err.message, true);
      }
    });

    els.filterTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        state.historyFilter = tab.dataset.filter;
        els.filterTabs.forEach((tb) => {
          const active = tb === tab;
          tb.classList.toggle('active', active);
          tb.setAttribute('aria-selected', String(active));
        });
        renderHistory();
      });
    });

    els.historyList.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('[data-copy-text]');
      if (copyBtn) {
        copyText(copyBtn.dataset.copyText, t('toast_text_copied'));
        return;
      }
      const delBtn = e.target.closest('[data-remove-id]');
      if (delBtn) {
        const id = delBtn.dataset.removeId;
        const res = await fetch(apiUrl(`/api/transfers/${encodeURIComponent(id)}`), { method: 'DELETE' });
        if (res.ok) {
          showToast(t('toast_item_deleted'));
          loadHistory();
        }
      }
    });

    els.btnClearHistory.addEventListener('click', async () => {
      if (state.history.length === 0) return;
      if (!confirm(t('confirm_clear_history'))) return;
      const res = await fetch(apiUrl('/api/transfers'), { method: 'DELETE' });
      if (res.ok) {
        showToast(t('toast_history_cleared'));
        loadHistory();
      }
    });

    els.deviceNameForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = els.deviceNameInput.value.trim();
      if (!name) {
        showToast(t('toast_name_empty'), true);
        return;
      }
      state.deviceName = name;
      localStorage.setItem('snabby_device_name', name);
      els.sidebarDeviceName.textContent = name;
      if (state.ws && state.ws.readyState === 1) {
        state.ws.send(JSON.stringify({ type: 'rename', name }));
      }
      showToast(t('toast_name_saved'));
    });

    els.toggleAutoAccept.addEventListener('change', () => {
      state.autoAccept = els.toggleAutoAccept.checked;
      localStorage.setItem('snabby_auto_accept', state.autoAccept ? '1' : '0');
    });

    els.toggleAutoDownload.addEventListener('change', () => {
      state.autoDownload = els.toggleAutoDownload.checked;
      localStorage.setItem('snabby_auto_download', state.autoDownload ? '1' : '0');
    });

    els.pinSettingsForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = els.pinSetInput.value.trim();
      const res = await fetch(apiUrl('/api/settings/pin'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'enable', pin }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'Failed', true);
        return;
      }
      els.pinSetInput.value = '';
      updatePinUi(true);
      showToast(t('toast_pin_enabled'));
    });

    els.btnDisablePin.addEventListener('click', async () => {
      const res = await fetch(apiUrl('/api/settings/pin'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'disable' }),
      });
      if (res.ok) {
        updatePinUi(false);
        showToast(t('toast_pin_disabled'));
      }
    });

    els.btnAcceptIncoming.addEventListener('click', () => respondIncoming(true));
    els.btnRejectIncoming.addEventListener('click', () => respondIncoming(false));
    els.incomingDialog.addEventListener('cancel', () => respondIncoming(false));

    els.pinVerifyForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      els.pinVerifyError.classList.add('hidden');
      const res = await fetch(apiUrl('/api/auth/verify'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: els.pinVerifyInput.value.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        els.pinVerifyError.textContent = data.error || 'PIN invalid';
        els.pinVerifyError.classList.remove('hidden');
        return;
      }
      els.pinGate.classList.add('hidden');
      els.appShell.classList.remove('hidden');
      bootApp();
    });
    window.addEventListener('online', ensureWsAlive);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') ensureWsAlive();
    });

    if (els.btnCloseIncomingText) {
      els.btnCloseIncomingText.addEventListener('click', () => {
        els.incomingTextPanel.classList.add('hidden');
      });
    }
    if (els.btnCopyIncomingText) {
      els.btnCopyIncomingText.addEventListener('click', () => {
        if (state.latestIncomingText) copyText(state.latestIncomingText, t('toast_text_copied'));
      });
    }
    if (els.btnClearDoneTransfers) {
      els.btnClearDoneTransfers.addEventListener('click', () => {
        for (const [id, item] of state.activeTransfers.entries()) {
          if (item.status === 'completed' || item.status === 'cancelled' || item.status === 'failed') {
            state.activeTransfers.delete(id);
          }
        }
        renderActiveTransfers();
      });
    }
    els.activeTransfersList.addEventListener('click', (e) => {
      const cancelBtn = e.target.closest('[data-cancel-transfer]');
      if (!cancelBtn) return;
      cancelTransfer(cancelBtn.dataset.cancelTransfer);
    });

    document.addEventListener('paste', (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const pastedFiles = [];
      for (const item of items) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) {
            const named = f.name && f.name !== 'image.png'
              ? f
              : new File([f], `clipboard_${Date.now()}.png`, { type: f.type || 'image/png' });
            pastedFiles.push(named);
          }
        }
      }
      if (pastedFiles.length > 0) {
        pastedFiles.forEach(snapshotStagedFile);
        state.stagedFiles.push(...pastedFiles);
        renderStagedFiles();
        showToast(t('toast_pasted_image'));
      }
    });

    if (els.btnGeneratePairQr) {
      els.btnGeneratePairQr.addEventListener('click', async () => {
        try {
          const res = await fetch(apiUrl('/api/pairing/create'), { method: 'POST' });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Gagal membuat QR Pairing');
          els.modalQrSvg.innerHTML = data.qrSvg;
          els.modalQrUrl.textContent = data.pairUrl;
          els.qrDialog.showModal();
          showToast(t('toast_pair_qr_ready'));
        } catch (err) {
          showToast(err.message, true);
        }
      });
    }

    if (els.toggleRequireTrusted) {
      els.toggleRequireTrusted.addEventListener('change', async () => {
        const res = await fetch(apiUrl('/api/settings/security'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requireTrusted: els.toggleRequireTrusted.checked }),
        });
        if (res.ok) showToast(t('toast_security_saved'));
      });
    }

    if (els.retentionSelect) {
      els.retentionSelect.addEventListener('change', async () => {
        const res = await fetch(apiUrl('/api/settings/security'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ retentionDays: Number(els.retentionSelect.value) }),
        });
        if (res.ok) showToast(t('toast_security_saved'));
      });
    }

    if (els.btnRunCleanup) {
      els.btnRunCleanup.addEventListener('click', async () => {
        const res = await fetch(apiUrl('/api/storage/cleanup'), { method: 'POST' });
        if (res.ok) {
          const data = await res.json();
          if (els.storageUsageBadge) els.storageUsageBadge.textContent = formatBytes(data.storageBytes || 0);
          showToast(t('toast_cleanup_done', { n: data.removedCount || 0 }));
          loadHistory();
        }
      });
    }

    if (els.trustedDevicesList) {
      els.trustedDevicesList.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-revoke-device]');
        if (!btn) return;
        const id = btn.dataset.revokeDevice;
        const res = await fetch(apiUrl(`/api/devices/${encodeURIComponent(id)}`), { method: 'DELETE' });
        if (res.ok) {
          showToast(t('toast_device_revoked'));
          loadTrustedDevices();
        }
      });
    }
  }

  function bootApp() {
    els.sidebarDeviceName.textContent = state.deviceName;
    els.deviceNameInput.value = state.deviceName;
    els.toggleAutoAccept.checked = state.autoAccept;
    els.toggleAutoDownload.checked = state.autoDownload;
    renderPeers();
    loadNetwork();
    loadHistory();
    connectWs();
  }

  async function init() {
    i18n.applyStaticTranslations();
    syncThemeIcons();
    bindEvents();
    const params = new URLSearchParams(location.search);
    const pairCode = params.get('pair');
    if (pairCode) {
      try {
        await fetch(apiUrl('/api/pairing/claim'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: pairCode,
            deviceId: state.deviceId,
            deviceName: state.deviceName,
            deviceType: state.deviceType,
          }),
        });
        history.replaceState({}, '', location.pathname);
      } catch {}
    }
    try {
      const res = await fetch(apiUrl('/api/auth/status'));
      const data = await res.json();
      if (data.pinEnabled && !data.authorized) {
        els.appShell.classList.add('hidden');
        els.pinGate.classList.remove('hidden');
        return;
      }
    } catch {}
    bootApp();
  }

  init();
})();
