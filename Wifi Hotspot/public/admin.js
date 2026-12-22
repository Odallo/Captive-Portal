/* LiveConnect Ops — staff dashboard client */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const REFRESH_MS = 1200;

  let adminState = null;
  let lastSignature = '';
  let serverOffset = 0;
  let refreshing = false;
  let justCreatedVoucher = null;
  let toastTimer = null;
  const previousStats = {};

  // ── Helpers ───────────────────────────────────────────────────────────

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* empty */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || 'Something went wrong. Please try again.');
      err.status = res.status;
      err.data = data || {};
      if (res.status === 401) window.location.replace('/admin');
      throw err;
    }
    return data || {};
  }

  function timeLabel(ms) {
    if (!ms) return '';
    try {
      return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } catch (_) {
      return '';
    }
  }

  function formatRemaining(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    const mm = String(minutes).padStart(2, '0');
    const ss = String(seconds).padStart(2, '0');
    return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function ksh(value) {
    const n = Number(value) || 0;
    return `KSh ${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }

  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    const first = parts[0][0] || '';
    const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
    return (first + last).toUpperCase();
  }

  function avatarIndex(name) {
    const s = String(name || '');
    let sum = 0;
    for (let i = 0; i < s.length; i += 1) sum += s.charCodeAt(i);
    return sum % 4;
  }

  function showToast(message) {
    const toast = $('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2800);
  }

  function setLive(ok) {
    const pill = $('#livePill');
    const text = $('#liveText');
    if (!pill || !text) return;
    pill.classList.toggle('is-offline', !ok);
    text.textContent = ok ? 'Live' : 'Reconnecting…';
  }

  function setStat(id, value, { animate = true, display = null } = {}) {
    const el = document.getElementById(id);
    if (!el) return;
    const next = display === null ? String(value) : String(display);
    const changed = el.textContent !== next;
    if (changed) {
      const prev = previousStats[id];
      const prevNum = typeof prev === 'number' ? prev : null;
      const nextNum = typeof value === 'number' ? value : null;
      el.textContent = next;
      if (animate && prevNum !== null && nextNum !== null && nextNum > prevNum) {
        el.classList.remove('is-bumped');
        void el.offsetWidth;
        el.classList.add('is-bumped');
      }
    }
    if (typeof value === 'number') previousStats[id] = value;
  }

  function computeSignature(state) {
    return JSON.stringify({
      stats: state.stats,
      sessions: state.sessions.map((s) => ({
        id: s.id, name: s.name, email: s.email, mpesaPhone: s.mpesaPhone,
        mpesaReceipt: s.mpesaReceipt, planName: s.planName, price: s.price, payment: s.payment, voucher: s.voucher, device: s.device, os: s.os,
        status: s.status, createdAt: s.createdAt, expiresAt: s.expiresAt, endedAt: s.endedAt,
      })),
      vouchers: state.vouchers,
    });
  }

  // ── Render ────────────────────────────────────────────────────────────

  function populatePlans(plans) {
    const select = $('#voucherPlan');
    if (!select || select.dataset.filled === '1' || !plans || !plans.length) return;
    select.innerHTML = plans.map((p) => (
      `<option value="${esc(p.id)}" ${p.id === 'day' ? 'selected' : ''}>${esc(p.name)} · ${esc(p.durationLabel)}</option>`
    )).join('');
    select.dataset.filled = '1';
  }

  function render() {
    if (!adminState) return;
    const { stats, sessions, vouchers, plans } = adminState;

    populatePlans(plans);

    setStat('statOnline', stats.onlineNow);
    setStat('statSessions', stats.sessionsToday);
    setStat('statRevenue', stats.revenueToday, { display: ksh(stats.revenueToday) });
    setStat('statVouchers', stats.vouchersAvailable);

    const sub = $('#statVoucherSub');
    if (sub) {
      sub.textContent = `${stats.vouchersRedeemed} redeemed of ${stats.vouchersTotal} issued`;
    }

    const count = $('#sessionCount');
    if (count) count.textContent = `${stats.onlineNow} online`;

    renderSessions(sessions);
    renderVouchers(vouchers, plans);
    renderChart(sessions);
    tickRemaining();
  }

  function renderSessions(sessions) {
    const tbody = $('#sessionsBody');
    if (!tbody) return;
    if (!sessions.length) {
      tbody.innerHTML = `
        <tr><td colspan="7">
          <div class="empty-state"><strong>No sessions yet.</strong>Open the LiveConnect portal and connect to see a user appear here live.</div>
        </td></tr>`;
      return;
    }

    const now = Date.now() + serverOffset;
    tbody.innerHTML = sessions.map((s) => {
      const active = s.status === 'active';
      const statusLabel = active ? 'Online' : s.status === 'expired' ? 'Expired' : 'Ended';
      const statusClass = active ? 'status-active' : s.status === 'expired' ? 'status-expired' : 'status-ended';
      const payLabel = s.payment === 'voucher'
        ? `Voucher ${s.voucher || ''} · free`
        : (s.payment === 'mpesa' || s.price > 0)
          ? `${ksh(s.price)} · M-Pesa${s.mpesaReceipt ? ` · ${s.mpesaReceipt}` : ''}`
          : 'Free';
      const remaining = active ? formatRemaining(s.expiresAt - now) : '—';
      return `
        <tr data-session="${esc(s.id)}">
          <td>
            <div class="guest-cell">
              <span class="avatar avatar-${avatarIndex(s.name)}" aria-hidden="true">${esc(initials(s.name))}</span>
              <div class="guest-text">
                <div class="guest-name">${esc(s.name)}</div>
                <div class="guest-email" title="${esc(s.email)}">${esc(s.email)}</div>
              </div>
            </div>
          </td>
          <td>
            <div class="cell-main">${esc(s.planName)}</div>
            <div class="cell-sub">${esc(payLabel)}</div>
          </td>
          <td class="col-device">
            <div class="cell-main">${esc(s.device)}</div>
            <div class="cell-sub">${esc(s.os)}</div>
          </td>
          <td><span class="mono-num">${esc(timeLabel(s.createdAt))}</span></td>
          <td>${active
            ? `<span class="mono-num" data-remaining="${esc(s.id)}" data-expires="${Number(s.expiresAt)}">${esc(remaining)}</span>`
            : '<span class="mono-num">—</span>'}</td>
          <td><span class="status-pill ${statusClass}">${statusLabel}</span></td>
          <td class="cell-action">${active
            ? `<button type="button" class="row-btn" data-end="${esc(s.id)}" aria-label="End session for ${esc(s.name)}">End</button>`
            : ''}</td>
        </tr>`;
    }).join('');
  }

  function renderVouchers(vouchers, plans) {
    const tbody = $('#vouchersBody');
    if (!tbody) return;
    if (!vouchers.length) {
      tbody.innerHTML = `
        <tr><td colspan="4">
          <div class="empty-state"><strong>No vouchers yet.</strong>Generate one above to hand out to a user.</div>
        </td></tr>`;
      return;
    }
    const planById = (id) => (plans || []).find((p) => p.id === id);

    tbody.innerHTML = vouchers.map((v) => {
      const plan = planById(v.planId);
      const available = v.status === 'available';
      const redeemed = !available && v.redeemedBy
        ? `<div class="cell-main">${esc(v.redeemedBy)}</div><div class="cell-sub">${esc(timeLabel(v.redeemedAt))}</div>`
        : '<span class="cell-muted">Not used yet</span>';
      return `
        <tr class="${justCreatedVoucher === v.code ? 'voucher-row-new' : ''}" data-voucher="${esc(v.code)}">
          <td>
            <div class="voucher-code-cell">
              <span class="voucher-code">${esc(v.code)}</span>
              <button type="button" class="copy-btn" data-copy="${esc(v.code)}" aria-label="Copy voucher code ${esc(v.code)}" title="Copy code">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/></svg>
              </button>
            </div>
          </td>
          <td>
            <div class="cell-main">${esc(plan ? plan.name : v.planId)}</div>
            <div class="cell-sub">${esc(plan ? `${plan.durationLabel} · ${plan.speed}` : '')}</div>
          </td>
          <td><span class="status-pill ${available ? 'status-available' : 'status-redeemed'}">${available ? 'Available' : 'Redeemed'}</span></td>
          <td>${redeemed}</td>
        </tr>`;
    }).join('');
  }

  function renderChart(sessions) {
    const chart = $('#chart');
    if (!chart) return;
    const now = new Date();
    const currentHourStart = new Date(now);
    currentHourStart.setMinutes(0, 0, 0);

    const buckets = [];
    for (let i = 9; i >= 0; i -= 1) {
      const start = currentHourStart.getTime() - i * 3600 * 1000;
      const end = start + 3600 * 1000;
      const count = sessions.filter((s) => s.createdAt >= start && s.createdAt < end).length;
      buckets.push({ start, count, isNow: i === 0 });
    }
    const max = Math.max(1, ...buckets.map((b) => b.count));
    const total = buckets.reduce((sum, b) => sum + b.count, 0);

    chart.innerHTML = buckets.map((b) => {
      const hour = new Date(b.start).getHours();
      const label = hour === 0 ? '12a' : hour < 12 ? `${hour}a` : hour === 12 ? '12p' : `${hour - 12}p`;
      const pct = b.count === 0 ? 0 : Math.max(8, Math.round((b.count / max) * 100));
      return `
        <div class="chart-col ${b.isNow ? 'is-now' : ''}" title="${b.count} ${b.count === 1 ? 'connection' : 'connections'} started at ${label}">
          <div class="chart-bar-wrap">
            <span class="chart-bar" style="height:${pct}%">${b.count ? `<span class="chart-val">${b.count}</span>` : ''}</span>
          </div>
          <span class="chart-label">${label}</span>
        </div>`;
    }).join('');

    const foot = $('#chartFoot');
    if (foot) foot.textContent = `${total} ${total === 1 ? 'connection' : 'connections'} started in the last 10 hours`;
  }

  function tickRemaining() {
    const now = Date.now() + serverOffset;
    $$('[data-remaining]').forEach((el) => {
      const expires = Number(el.dataset.expires);
      if (!Number.isFinite(expires)) return;
      const rem = expires - now;
      el.textContent = rem > 0 ? formatRemaining(rem) : '—';
    });
  }

  // ── Data ──────────────────────────────────────────────────────────────

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const data = await api('/api/admin/state');
      adminState = data;
      serverOffset = (data.serverTime || Date.now()) - Date.now();
      setLive(true);
      const sig = computeSignature(data);
      if (sig !== lastSignature) {
        lastSignature = sig;
        render();
      } else {
        tickRemaining();
      }
    } catch (_) {
      setLive(false);
    } finally {
      refreshing = false;
    }
  }

  // ── Interactions ──────────────────────────────────────────────────────

  $('#sessionsBody').addEventListener('click', async (e) => {
    const btn = e.target.closest && e.target.closest('[data-end]');
    if (!btn) return;
    const id = btn.dataset.end;
    const row = btn.closest('tr');
    const name = row ? (row.querySelector('.guest-name')?.textContent || 'user') : 'user';
    btn.disabled = true;
    btn.textContent = 'Ending…';
    try {
      await api(`/api/admin/sessions/${encodeURIComponent(id)}/end`, { method: 'POST', body: '{}' });
      showToast(`Ended session for ${name}`);
      lastSignature = '';
      await refresh();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = 'End';
      showToast(err.message || 'Could not end the session.');
    }
  });

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest && e.target.closest('[data-copy]');
    if (!btn) return;
    const code = btn.dataset.copy;
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(code);
        copied = true;
      }
    } catch (_) { copied = false; }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = code;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        ta.remove();
      } catch (_) { copied = false; }
    }
    showToast(copied ? `Copied ${code} to clipboard` : `Voucher code: ${code}`);
  });

  $('#voucherForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const select = $('#voucherPlan');
    const btn = $('#generateVoucher');
    if (!select || !btn) return;
    const planId = select.value;
    btn.disabled = true;
    btn.textContent = 'Generating…';
    try {
      const data = await api('/api/admin/vouchers', {
        method: 'POST',
        body: JSON.stringify({ planId }),
      });
      justCreatedVoucher = data.voucher.code;
      showToast(`Voucher ${data.voucher.code} created for ${data.plan.name}`);
      lastSignature = '';
      await refresh();
      justCreatedVoucher = null;
    } catch (err) {
      showToast(err.message || 'Could not create a voucher.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Generate code';
    }
  });

  // Sign out
  const logoutBtn = $('#logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      logoutBtn.disabled = true;
      logoutBtn.textContent = 'Signing out…';
      try {
        await api('/api/admin/logout', { method: 'POST', body: '{}' });
      } catch (_) { /* redirect to sign-in either way */ }
      window.location.replace('/admin');
    });
  }

  // Reset data dialog
  const resetDialog = $('#resetDialog');
  $('#resetBtn').addEventListener('click', () => {
    if (resetDialog && !resetDialog.open) resetDialog.showModal();
  });
  $('#resetClose').addEventListener('click', () => resetDialog && resetDialog.close());
  $('#resetCancel').addEventListener('click', () => resetDialog && resetDialog.close());
  resetDialog.addEventListener('click', (e) => {
    if (e.target === resetDialog) resetDialog.close();
  });
  $('#resetConfirm').addEventListener('click', async () => {
    const btn = $('#resetConfirm');
    btn.disabled = true;
    btn.textContent = 'Resetting…';
    try {
      await api('/api/admin/reset', { method: 'POST', body: '{}' });
      resetDialog.close();
      previousStats.statOnline = undefined;
      lastSignature = '';
      await refresh();
      showToast('Data reset to the original sample snapshot');
    } catch (err) {
      showToast(err.message || 'Reset failed. Is the server running?');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Reset data';
    }
  });

  // ── Boot ──────────────────────────────────────────────────────────────

  function initChrome() {
    const hour = new Date().getHours();
    const greeting = hour < 12 ? 'Good morning, operator.' : hour < 18 ? 'Good afternoon, operator.' : 'Good evening, operator.';
    const greetingEl = $('#greeting');
    if (greetingEl) greetingEl.textContent = greeting;
    const dateEl = $('#adminDate');
    if (dateEl) {
      dateEl.textContent = new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
    }
  }

  initChrome();
  refresh();
  setInterval(refresh, REFRESH_MS);
  setInterval(tickRemaining, 500);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      lastSignature = '';
      refresh();
    }
  });
})();
