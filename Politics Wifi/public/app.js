/* Civic Renewal campaign captive portal */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const els = {
    screen: $('#screen'),
    title: $('#viewTitle'),
    sub: $('#viewSub'),
    stepper: $('#stepper'),
  };

  const state = {
    campaign: null,
    device: null,
    session: null,
    view: 'manifesto',
    serverOffset: 0,
    tickTimer: null,
    pollTimer: null,
  };

  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* empty */ }
    if (!res.ok) {
      const err = new Error((data && (data.error || data.message)) || 'Something went wrong.');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function serverNow() {
    return Date.now() + state.serverOffset;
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

  function timeLabel(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function setLoading(button, loading, loadingText = 'Please wait…') {
    if (!button) return;
    if (loading) {
      button.dataset.originalText = button.textContent;
      button.disabled = true;
      button.textContent = loadingText;
    } else {
      button.disabled = false;
      button.textContent = button.dataset.originalText || button.textContent;
    }
  }

  function setStep(step) {
    $$('.step', els.stepper).forEach((el) => {
      const n = Number(el.dataset.step);
      el.classList.toggle('is-active', n === step);
      el.classList.toggle('is-done', step > n);
    });
    $$('.step-line', els.stepper).forEach((el, i) => el.classList.toggle('is-done', step > i + 1));
  }

  function manifestHTML() {
    return `
      <div class="manifesto view-enter">
        <div class="manifesto-intro">
          <p class="manifesto-kicker">Manifesto · 2026</p>
          <h2>Four priorities for Mavuno Ward</h2>
          <p>Practical commitments, clear timelines and transparent public reporting.</p>
        </div>
        <div class="priority-grid">
          <article>
            <span class="priority-number">01</span>
            <div><h3>Jobs & enterprise</h3><p>Small-business grants, ward supplier lists and youth skills training.</p></div>
          </article>
          <article>
            <span class="priority-number">02</span>
            <div><h3>Water & sanitation</h3><p>Reliable boreholes, clean public points and faster broken-pipe repairs.</p></div>
          </article>
          <article>
            <span class="priority-number">03</span>
            <div><h3>Schools & health</h3><p>School equipment, clinic stock checks and better community outreach.</p></div>
          </article>
          <article>
            <span class="priority-number">04</span>
            <div><h3>Safe, connected streets</h3><p>Street lighting, working drainage and more accountable ward projects.</p></div>
          </article>
        </div>
        <button type="button" class="btn btn-primary btn-lg" id="continueSupport">
          <span>Continue to support</span><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
        </button>
      </div>`;
  }

  function supportHTML() {
    const campaign = state.campaign || {};
    return `
      <div class="support view-enter">
        <div class="candidate-card">
          <div class="candidate-avatar" aria-hidden="true">DK</div>
          <div>
            <span class="candidate-party">${esc(campaign.party || 'Civic Renewal Movement')}</span>
            <strong>${esc(campaign.candidate || 'Hon. David Kariuki')}</strong>
            <span>${esc(campaign.ward || 'Mavuno Ward')}</span>
          </div>
        </div>
        <div class="support-question">
          <p class="eyebrow">One simple question</p>
          <h2>Do you support ${esc(campaign.candidate || 'Hon. David Kariuki')}?</h2>
          <p>Your answer controls whether this hotspot grants you free community Wi-Fi.</p>
        </div>
        <div class="support-actions">
          <button type="button" class="btn btn-primary btn-lg" id="supportYes">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 12.5l5 5 10-11"/></svg>
            <span>Yes, I support</span>
          </button>
          <button type="button" class="btn btn-secondary btn-lg" id="supportNo">No, not now</button>
        </div>
        <button type="button" class="back-link" id="backManifesto">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>
          Read the manifesto again
        </button>
      </div>`;
  }

  function connectingHTML() {
    return `
      <div class="connecting view-enter">
        <div class="wifi-anim" aria-hidden="true"><span></span><i></i><b></b></div>
        <h2>Connecting your device…</h2>
        <p>Confirming your support response and opening the community network.</p>
        <div class="connect-checks">
          <span class="is-done">Support confirmed</span>
          <span class="is-done">Free pass authorised</span>
          <span class="is-working">Joining ${esc((state.campaign && state.campaign.ssid) || 'CIVIC_RENEWAL')}</span>
        </div>
      </div>`;
  }

  function connectedHTML() {
    const s = state.session;
    const started = s ? timeLabel(s.createdAt) : '';
    const ends = s ? timeLabel(s.expiresAt) : '';
    return `
      <div class="connected view-enter">
        <div class="connected-seal" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg>
        </div>
        <p class="eyebrow">Support confirmed</p>
        <h2>You’re connected.</h2>
        <p class="connected-lede">Thank you for supporting the Civic Renewal Movement.</p>
        <div class="session-card">
          <div class="session-top">
            <div><span>Free Wi-Fi time</span><strong id="countdown">${esc(formatRemaining(s.expiresAt - serverNow()))}</strong></div>
            <span class="free-pill">FREE · 24 HOURS</span>
          </div>
          <div class="progress"><span id="sessionProgress"></span></div>
          <div class="session-meta">
            <div><span>Network</span><strong>${esc((state.campaign && state.campaign.ssid) || 'CIVIC_RENEWAL')}</strong></div>
            <div><span>Started</span><strong>${esc(started)}</strong></div>
            <div><span>Ends</span><strong>${esc(ends)}</strong></div>
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-lg" id="endSession">End free session</button>
        <p class="field-error connected-error" id="connectedError" role="alert"></p>
      </div>`;
  }

  function declinedHTML() {
    return `
      <div class="declined view-enter">
        <div class="declined-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M9 9l6 6M15 9l-6 6"/></svg>
        </div>
        <p class="eyebrow">Response received</p>
        <h2>No Wi-Fi session was started.</h2>
        <p>Thank you for reading the manifesto. You can review it again or leave this page.</p>
        <button type="button" class="btn btn-secondary btn-lg" id="viewManifestoAgain">View manifesto again</button>
      </div>`;
  }

  function endedHTML() {
    return `
      <div class="declined view-enter">
        <div class="declined-mark muted" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>
        </div>
        <p class="eyebrow">Session ended</p>
        <h2>The free Wi-Fi session has ended.</h2>
        <p>Return to the manifesto if you would like to answer the support question again.</p>
        <button type="button" class="btn btn-primary btn-lg" id="viewManifestoAgain">Return to manifesto</button>
      </div>`;
  }

  function render() {
    els.stepper.classList.toggle('is-hidden', state.view === 'connected' || state.view === 'declined' || state.view === 'ended');

    let step = 1;
    let title = 'The Civic Renewal manifesto.';
    let sub = 'Read our commitments for Mavuno Ward.';

    if (state.view === 'manifesto') {
      step = 1;
      title = 'The Civic Renewal manifesto.';
      sub = 'Read our commitments for Mavuno Ward.';
      els.screen.innerHTML = manifestHTML();
    } else if (state.view === 'support') {
      step = 2;
      title = 'Support the campaign.';
      sub = 'Your answer determines whether you receive free community Wi-Fi.';
      els.screen.innerHTML = supportHTML();
    } else if (state.view === 'connecting') {
      step = 3;
      title = 'Opening the network.';
      sub = 'Please wait while we connect this device.';
      els.screen.innerHTML = connectingHTML();
    } else if (state.view === 'connected') {
      title = 'Your free pass is active.';
      sub = 'Keep this page open to monitor your remaining time.';
      els.screen.innerHTML = connectedHTML();
    } else if (state.view === 'declined') {
      title = 'Thank you for reading.';
      sub = 'The support response was recorded anonymously.';
      els.screen.innerHTML = declinedHTML();
    } else {
      title = 'Session closed.';
      sub = 'This device is no longer connected.';
      els.screen.innerHTML = endedHTML();
    }

    els.title.textContent = title;
    els.sub.textContent = sub;
    setStep(step);
  }

  function cleanupLoops() {
    if (state.tickTimer) clearInterval(state.tickTimer);
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.tickTimer = null;
    state.pollTimer = null;
  }

  function tickConnected() {
    if (!state.session) return;
    const remaining = Math.max(0, state.session.expiresAt - serverNow());
    const countdown = $('#countdown');
    if (countdown) countdown.textContent = formatRemaining(remaining);
    const bar = $('#sessionProgress');
    if (bar) {
      const pct = state.session.durationMin ? Math.max(0, Math.min(100, (remaining / (state.session.durationMin * 60 * 1000)) * 100)) : 0;
      bar.style.width = `${pct}%`;
    }
    if (remaining <= 0) {
      state.view = 'ended';
      state.session.status = 'expired';
      render();
      cleanupLoops();
    }
  }

  async function pollSession() {
    try {
      const data = await api('/api/session');
      if (!data.session) {
        state.session = null;
        state.view = 'ended';
        render();
        cleanupLoops();
        return;
      }
      state.serverOffset = (data.serverTime || Date.now()) - Date.now();
      state.session = data.session;
      if (state.session.status !== 'active') {
        state.view = 'ended';
        render();
        cleanupLoops();
      }
    } catch (_) { /* Keep the last known state. */ }
  }

  function startConnectedLoops() {
    cleanupLoops();
    tickConnected();
    state.tickTimer = setInterval(tickConnected, 500);
    state.pollTimer = setInterval(pollSession, 6000);
  }

  async function chooseSupport(button, support) {
    setLoading(button, true, support ? 'Opening Wi-Fi…' : 'Submitting…');
    if (!support) {
      try {
        await api('/api/support/decline', { method: 'POST', body: '{}' });
        state.view = 'declined';
        render();
      } catch (err) {
        setLoading(button, false);
        alert(err.message || 'Could not submit your response. Please try again.');
      }
      return;
    }

    state.view = 'connecting';
    render();

    try {
      const result = await api('/api/connect', { method: 'POST', body: JSON.stringify({ support: true }) });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      state.session = result.session;
      state.serverOffset = (result.serverTime || Date.now()) - Date.now();
      state.view = 'connected';
      render();
      startConnectedLoops();
      els.title.focus({ preventScroll: true });
    } catch (err) {
      if (err.status === 409 && err.data && err.data.session) {
        state.session = err.data.session;
        state.view = 'connected';
        render();
        startConnectedLoops();
      } else {
        state.view = 'support';
        render();
        alert(err.message || 'Could not create your free session. Please try again.');
      }
    }
  }

  async function endSession(button) {
    const errEl = $('#connectedError');
    setLoading(button, true, 'Ending…');
    try {
      await api('/api/disconnect', { method: 'POST', body: '{}' });
      cleanupLoops();
      state.session = null;
      state.view = 'ended';
      render();
    } catch (err) {
      setLoading(button, false);
      if (errEl) {
        errEl.textContent = err.message || 'Could not end the session. Please try again.';
        errEl.classList.add('is-visible');
      }
    }
  }

  els.screen.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    if (button.id === 'continueSupport') {
      state.view = 'support';
      render();
      els.title.focus({ preventScroll: true });
    } else if (button.id === 'backManifesto' || button.id === 'viewManifestoAgain') {
      cleanupLoops();
      state.session = null;
      state.view = 'manifesto';
      render();
      els.title.focus({ preventScroll: true });
    } else if (button.id === 'supportYes') {
      chooseSupport(button, true);
    } else if (button.id === 'supportNo') {
      chooseSupport(button, false);
    } else if (button.id === 'endSession') {
      endSession(button);
    }
  });

  async function boot() {
    try {
      const data = await api('/api/bootstrap');
      state.campaign = data.campaign;
      state.device = data.device;
      state.serverOffset = (data.serverTime || Date.now()) - Date.now();
      if (data.session && data.session.status === 'active') {
        state.session = data.session;
        state.view = 'connected';
        render();
        startConnectedLoops();
      } else {
        state.view = 'manifesto';
        render();
      }

      if (new URLSearchParams(location.search).get('redirected') === '1') {
        els.title.textContent = 'Read the manifesto to continue.';
      }
    } catch (_) {
      els.title.textContent = 'The portal could not load.';
      els.sub.textContent = 'Please reconnect and try again.';
      els.screen.innerHTML = '<div class="boot-error"><p>Check your Wi-Fi connection, then reload this page.</p><button type="button" class="btn btn-primary" onclick="location.reload()">Try again</button></div>';
    }
  }

  boot();
})();
