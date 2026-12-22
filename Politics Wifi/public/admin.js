/* Civic Renewal campaign operations dashboard */
(() => {
  'use strict';
  const $ = (sel, root = document) => root.querySelector(sel);

  let serverOffset = 0;
  let refreshing = false;
  let lastSignature = '';
  let toastTimer = null;

  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* empty */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || 'Could not complete the request.');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function timeLabel(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function formatRemaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function showToast(message) {
    const toast = $('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2800);
  }

  function setLive(live) {
    const dot = $('.live-dot');
    if (dot) dot.classList.toggle('is-live', live);
  }

  function renderSessions(sessions) {
    const tbody = $('#sessionsBody');
    if (!tbody) return;
    if (!sessions.length) {
      tbody.innerHTML = '<tr><td colspan="7"><div class="empty-state">No supporter sessions yet.</div></td></tr>';
      return;
    }
    const now = Date.now() + serverOffset;
    tbody.innerHTML = sessions.map((s) => {
      const active = s.status === 'active';
      const statusLabel = active ? 'Online' : s.status === 'expired' ? 'Expired' : 'Ended';
      const statusClass = active ? 'status-active' : s.status === 'expired' ? 'status-expired' : 'status-ended';
      const remaining = active ? formatRemaining(s.expiresAt - now) : '—';
      return `
        <tr data-session="${esc(s.id)}">
          <td><div class="guest-cell"><span class="status-mark" aria-hidden="true">✓</span><div class="guest-text"><div class="guest-name">Support confirmed</div><div class="guest-email">Anonymous response</div></div></div></td>
          <td><div class="cell-main">${esc(s.planName)}</div><div class="cell-sub">${esc(s.durationLabel)} · Free</div></td>
          <td><div class="cell-main">${esc(s.device)}</div><div class="cell-sub">${esc(s.os)}</div></td>
          <td><span class="mono-num">${esc(timeLabel(s.createdAt))}</span></td>
          <td>${active ? `<span class="mono-num" data-expires="${Number(s.expiresAt)}">${esc(remaining)}</span>` : '<span class="mono-num">—</span>'}</td>
          <td><span class="status-pill ${statusClass}">${statusLabel}</span></td>
          <td>${active ? `<button type="button" class="row-btn" data-end="${esc(s.id)}">End</button>` : ''}</td>
        </tr>`;
    }).join('');
  }

  function render(data) {
    const stats = data.stats;
    const sessions = data.sessions;

    $('#statOnline').textContent = stats.supportersOnline;
    $('#statSessions').textContent = stats.sessionsToday;
    $('#statGranted').textContent = stats.supportGrantedToday;
    $('#statDeclines').textContent = stats.declinesToday;
    $('#statResponseSub').textContent = `${stats.responsesToday} responses today`;

    const todaySupport = stats.supportGrantedToday;
    const todayDeclines = stats.declinesToday;
    const total = todaySupport + todayDeclines;
    $('#responseSupport').textContent = todaySupport;
    $('#responseDecline').textContent = todayDeclines;
    $('#supportBar').style.width = `${total ? Math.round((todaySupport / total) * 100) : 0}%`;

    const online = stats.supportersOnline;
    $('#sessionCount').textContent = `${online} online`;
    renderSessions(sessions);
  }

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const data = await api('/api/admin/state');
      serverOffset = (data.serverTime || Date.now()) - Date.now();
      setLive(true);
      const signature = JSON.stringify({ stats: data.stats, sessions: data.sessions });
      if (signature !== lastSignature) {
        lastSignature = signature;
        render(data);
      }
    } catch (err) {
      setLive(false);
      if (err.status === 401) location.replace('/admin');
    } finally {
      refreshing = false;
    }
  }

  function tickRemaining() {
    const now = Date.now() + serverOffset;
    document.querySelectorAll('[data-expires]').forEach((el) => {
      const expires = Number(el.dataset.expires);
      el.textContent = expires > now ? formatRemaining(expires - now) : '—';
    });
  }

  $('#sessionsBody').addEventListener('click', async (e) => {
    const button = e.target.closest('[data-end]');
    if (!button) return;
    button.disabled = true;
    button.textContent = 'Ending…';
    try {
      await api(`/api/admin/sessions/${encodeURIComponent(button.dataset.end)}/end`, { method: 'POST', body: '{}' });
      showToast('Supporter session ended');
      lastSignature = '';
      await refresh();
    } catch (err) {
      button.disabled = false;
      button.textContent = 'End';
      showToast(err.message || 'Could not end the session.');
    }
  });

  const resetDialog = $('#resetDialog');
  $('#resetBtn').addEventListener('click', () => resetDialog.showModal());
  $('#resetClose').addEventListener('click', () => resetDialog.close());
  $('#resetCancel').addEventListener('click', () => resetDialog.close());
  $('#resetConfirm').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    button.textContent = 'Resetting…';
    try {
      await api('/api/admin/reset', { method: 'POST', body: '{}' });
      resetDialog.close();
      showToast('Campaign data restored');
      lastSignature = '';
      await refresh();
    } catch (err) {
      showToast(err.message || 'Could not reset the campaign data.');
    } finally {
      button.disabled = false;
      button.textContent = 'Reset data';
    }
  });

  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('/api/admin/logout', { method: 'POST', body: '{}' }); } catch (_) { /* empty */ }
    location.replace('/admin');
  });

  const now = new Date();
  $('#admDate').textContent = now.toLocaleDateTimeString ? now.toLocaleDateTimeString([], { weekday: 'short', month: 'short', day: 'numeric' }) : now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });

  setInterval(tickRemaining, 500);
  setInterval(refresh, 4000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  refresh();
})();
