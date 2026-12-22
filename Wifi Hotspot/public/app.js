/* LiveConnect Hotspot — portal client */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const els = {
    screen: $('#screen'),
    title: $('#viewTitle'),
    sub: $('#viewSub'),
    stepper: $('#stepper'),
    card: $('#portalCard'),
    notice: $('#noticeBanner'),
    noticeText: $('#noticeText'),
    noticeClose: $('#noticeClose'),
  };

  const state = {
    plans: [],
    device: { label: 'This device', os: 'Web browser', kind: 'laptop' },
    session: null,
    view: 'choose',
    selectedPlanId: 'hour',
    voucher: null, // { code, plan, price }
    voucherOpen: false,
    form: {
      name: '',
      email: '',
      mpesaPhone: '0712 345 678',
      terms: false,
    },
    serverOffset: 0,
    redirectNotice: false,
    tickTimer: null,
    pollTimer: null,
    connectTimers: [],
  };

  const FIELD_MAP = {
    name: 'nameErr',
    email: 'emailErr',
    mpesaPhone: 'mpesaPhoneErr',
    terms: 'termsErr',
  };
  const FIELD_ORDER = ['name', 'email', 'mpesaPhone', 'terms'];

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  const POLICIES = {
    terms: {
      title: 'Acceptable Use Policy',
      html: `
        <p>LiveConnect Hotspot provides prepaid Wi-Fi bundles for homes, hostels, shops and public hotspots. By buying a bundle or connecting, you agree to use the network lawfully and fairly.</p>
        <h3>Please do</h3>
        <ul>
          <li>Keep your phone and accounts protected with a screen lock and strong passwords.</li>
          <li>Use a VPN or mobile data for banking and other sensitive logins.</li>
          <li>Contact support if your bundle won't activate or the connection is slow.</li>
        </ul>
        <h3>Please don't</h3>
        <ul>
          <li>Run servers, scrapers, torrents or heavy downloads that slow the network for others.</li>
          <li>Try to access other users' devices or the operator's internal systems.</li>
          <li>Use the network for anything unlawful, harassing, fraudulent or infringing.</li>
        </ul>
        <p>We may limit speed or end a session that disrupts the network. Bundles are personal to the paying number, start when activated and expire automatically at the end of their term or data allowance.</p>
        <p><em>This is a simulated environment. No real network access is granted or restricted, and no real payment is taken.</em></p>`,
    },
    privacy: {
      title: 'Privacy Notice',
      html: `
        <p>To activate and support your LiveConnect bundle we collect your name, email address, basic device information (browser type and operating system) and the M-Pesa phone number used for payment.</p>
        <ul>
          <li><strong>What we use it for:</strong> activating and managing your session, issuing your receipt, and helping support troubleshoot if you ask.</li>
          <li><strong>M-Pesa details:</strong> your phone number is used to match your payment to this bundle. We never see or store your M-Pesa PIN.</li>
          <li><strong>How long we keep it:</strong> session and payment records are kept for 30 days for billing and network operations, then deleted.</li>
          <li><strong>What we never do:</strong> sell your details or use them for advertising.</li>
          <li><strong>Browsing activity:</strong> this network does not inspect, log or store the pages you visit.</li>
        </ul>
        <p>You can ask support to delete your details at any time. In a real deployment, this notice would name the operator, their contact address and how to exercise your rights under Kenya's Data Protection Act.</p>
        <p><em>This is a simulated environment. Information entered here is stored only in a local file on this machine.</em></p>`,
    },
  };

  // ── Utilities ────────────────────────────────────────────────────────

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  function serverNow() {
    return Date.now() + state.serverOffset;
  }

  function ksh(value) {
    const n = Number(value) || 0;
    return `KSh ${n.toLocaleString('en-US')}`;
  }

  function normalizeKePhone(raw) {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.length === 10 && d[0] === '0' && '71'.includes(d[1])) d = `254${d.slice(1)}`;
    else if (d.length === 9 && '71'.includes(d[0])) d = `254${d}`;
    return /^254[71]\d{8}$/.test(d) ? d : null;
  }

  function formatPhoneInput(raw) {
    let d = String(raw || '').replace(/\D/g, '').slice(0, 12);
    if (d.startsWith('254')) {
      const rest = d.slice(3);
      return (`+254 ${rest}`.replace(/(\d{3})(?=\d)/g, '$1 ')).trim();
    }
    if (d.length > 10) d = d.slice(0, 10);
    if (d.length <= 4) return d;
    if (d.length <= 7) return `${d.slice(0, 4)} ${d.slice(4)}`;
    return `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  }

  function needsMpesa(plan) {
    return !!plan && !state.voucher && plan.price > 0;
  }

  function planById(id) {
    return state.plans.find((p) => p.id === id) || null;
  }

  function activePlan() {
    return state.voucher ? state.voucher.plan : planById(state.selectedPlanId) || state.plans[0] || null;
  }

  function timeLabel(ms) {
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

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    let data = null;
    try { data = await res.json(); } catch (_) { /* empty body */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || 'Something went wrong. Please try again.');
      err.status = res.status;
      err.data = data || {};
      throw err;
    }
    return data || {};
  }

  function deviceIcon(kind) {
    if (kind === 'phone') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>';
    }
    if (kind === 'tablet') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="2.5" width="16" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="11.5" rx="2"/><path d="M2.5 19.5h19"/></svg>';
  }

  function arrowSvg() {
    return '<svg class="btn-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  }

  function lockSvg() {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
  }

  function setLoading(btn, loading, loadingText) {
    if (!btn) return;
    if (loading) {
      if (!btn.dataset.originalHtml) btn.dataset.originalHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span><span>${esc(loadingText || 'Working…')}</span>`;
    } else {
      btn.disabled = false;
      if (btn.dataset.originalHtml) {
        btn.innerHTML = btn.dataset.originalHtml;
        delete btn.dataset.originalHtml;
      }
    }
  }

  // ── Rendering ────────────────────────────────────────────────────────

  function render() {
    cleanupLoops();
    const v = state.view;
    const s = state.session;

    els.stepper.classList.toggle('is-hidden', v === 'connected' || v === 'ended');

    let copy;
    if (v === 'choose') {
      copy = {
        step: 1,
        title: 'Choose a bundle.',
        sub: "Pick the bundle that suits you, then pay with M-Pesa. Your time starts the moment you connect.",
      };
    } else if (v === 'details') {
      copy = {
        step: 2,
        title: 'Your details.',
        sub: "Enter your details and M-Pesa number so we can activate your bundle.",
      };
    } else if (v === 'paying') {
      copy = {
        step: 2,
        title: 'Check your phone.',
        sub: `We sent an M-Pesa request for ${ksh(activePlan()?.price || 0)} to ${state.form.mpesaPhone}. Enter your M-Pesa PIN on your phone to approve it.`,
      };
    } else if (v === 'connecting') {
      copy = {
        step: 3,
        title: 'Connecting you…',
        sub: "Hold tight — we're activating your session on LiveConnect_WiFi.",
      };
    } else if (v === 'connected') {
      const first = ((s && s.name) || '').trim().split(/\s+/)[0] || 'friend';
      copy = {
        step: 0,
        title: `You're online, ${first}.`,
        sub: "Your device is connected to LiveConnect_WiFi. Everything should work now — watch your bundle time below.",
      };
    } else {
      const wasEnded = !!(s && s.status === 'ended');
      copy = {
        step: 0,
        title: wasEnded ? "You've been disconnected." : 'Your bundle has ended.',
        sub: wasEnded
          ? "You're offline now. Buy a new bundle whenever you're ready — it takes about 20 seconds."
          : "Your time ran out. Buy a new bundle and you'll be back online in about 20 seconds.",
      };
    }

    els.title.textContent = copy.title;
    els.sub.textContent = copy.sub;

    if (copy.step > 0) {
      $$('.step', els.stepper).forEach((el) => {
        const n = Number(el.dataset.step);
        el.classList.toggle('is-active', n === copy.step);
        el.classList.toggle('is-done', n < copy.step);
      });
      $$('.step-line', els.stepper).forEach((el, i) => {
        el.classList.toggle('is-done', copy.step > i + 1);
      });
    }

    if (v === 'choose') els.screen.innerHTML = chooseHTML();
    else if (v === 'details') els.screen.innerHTML = detailsHTML();
    else if (v === 'paying') els.screen.innerHTML = payingHTML();
    else if (v === 'connecting') els.screen.innerHTML = connectingHTML();
    else if (v === 'connected') els.screen.innerHTML = connectedHTML();
    else els.screen.innerHTML = endedHTML();

    const showNotice = state.redirectNotice && v === 'choose';
    els.notice.hidden = !showNotice;
    if (showNotice) {
      els.noticeText.innerHTML = "<strong>Redirected here by the hotspot.</strong> Your device wasn't online yet, so the gateway sent you to this payment page — that's a captive portal at work. Choose a bundle below to get online.";
    }
  }

  function renderBootError(message) {
    els.title.textContent = "We couldn't load the bundles.";
    els.sub.textContent = 'The LiveConnect hotspot service seems to be unreachable. Check your connection and try again.';
    els.screen.innerHTML = `
      <div class="view-enter">
        <div class="alert is-visible" role="alert">${esc(message || 'Connection failed.')}</div>
        <button type="button" class="btn btn-primary btn-lg" id="retryBoot" style="margin-top:14px">Try again</button>
      </div>`;
    els.stepper.classList.add('is-hidden');
  }

  // ── Step 1 · Choose a bundle ─────────────────────────────────────────

  function currentCtaText() {
    const plan = activePlan();
    if (!plan) return 'Continue';
    if (state.voucher) return 'Continue — Voucher applied';
    return plan.price > 0 ? `Continue — ${ksh(plan.price)}` : 'Continue — Free';
  }

  function planCardHTML(plan) {
    const checked = !state.voucher && state.selectedPlanId === plan.id;
    const badgeClass = plan.id === 'day' ? 'badge-pop' : 'badge-value';
    const badge = plan.badge ? `<span class="badge ${badgeClass}">${esc(plan.badge)}</span>` : '';
    const price = plan.price > 0
      ? `<span class="cur">KSh</span> ${Number(plan.price).toLocaleString('en-US')}`
      : 'Free';
    const unit = plan.price > 0 ? 'once-off' : 'no payment';
    return `
      <button type="button" class="plan-card" role="radio" aria-checked="${checked}" data-plan="${esc(plan.id)}" tabindex="${checked ? '0' : '-1'}">
        <span class="radio-dot" aria-hidden="true"></span>
        <span class="plan-main">
          <span class="plan-name-row"><span class="plan-name">${esc(plan.name)}</span>${badge}</span>
          <span class="plan-meta">${esc(plan.durationLabel)} · ${esc(plan.speed)}</span>
          <span class="plan-desc">${esc(plan.desc)}</span>
        </span>
        <span class="plan-price">
          <span class="amount">${price}</span>
          <span class="unit">${unit}</span>
        </span>
      </button>`;
  }

  function appliedVoucherHTML(v) {
    const p = v.plan;
    return `
      <div class="applied-card">
        <span class="applied-check" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg>
        </span>
        <span class="applied-text">
          <span class="applied-title">Voucher ${esc(v.code)} applied</span>
          <span class="applied-sub">${esc(p.name)} · ${esc(p.durationLabel)} · ${esc(p.speed)} · free with voucher</span>
        </span>
        <button type="button" class="link-btn" id="removeVoucher">Remove</button>
      </div>`;
  }

  function chooseHTML() {
    const voucher = state.voucher;
    const cta = currentCtaText();
    return `
      <div class="detect-row">
        <span class="chip">${deviceIcon(state.device.kind)} ${esc(state.device.label)} · ${esc(state.device.os)}</span>
        <span class="chip"><span class="dot" aria-hidden="true"></span>LiveConnect_WiFi</span>
      </div>
      <form class="choose-form" id="chooseForm" novalidate>
        <div class="plan-area" ${voucher ? 'hidden' : ''}>
          <div class="plan-list" role="radiogroup" aria-label="Choose a bundle">
            ${state.plans.map(planCardHTML).join('')}
          </div>
          <div class="voucher-toggle-row">
            <button type="button" class="link-btn" id="voucherToggle" aria-expanded="${state.voucherOpen}" aria-controls="voucherEntry">Have a voucher code?</button>
          </div>
          <div class="voucher-entry" id="voucherEntry" ${state.voucherOpen ? '' : 'hidden'}>
            <label class="sr-only" for="voucherInput">Voucher code</label>
            <input class="input code-input" id="voucherInput" placeholder="e.g. LIVE20" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="24">
            <button type="button" class="btn btn-secondary" id="applyVoucher">Apply</button>
          </div>
          <p class="field-error" id="voucherError" role="alert"></p>
        </div>
        <div id="voucherApplied">${voucher ? appliedVoucherHTML(voucher) : ''}</div>
        <button type="submit" class="btn btn-primary btn-lg" id="chooseCta">
          <span id="chooseCtaLabel">${esc(cta)}</span>
          ${arrowSvg()}
        </button>
        <p class="fineprint">${lockSvg()} Simulated M-Pesa checkout · no real charge</p>
      </form>`;
  }

  function selectPlan(planId) {
    if (state.voucher || !planById(planId)) return;
    state.selectedPlanId = planId;
    $$('.plan-card', els.screen).forEach((card) => {
      const on = card.dataset.plan === planId;
      card.setAttribute('aria-checked', on ? 'true' : 'false');
      card.tabIndex = on ? 0 : -1;
    });
    const label = $('#chooseCtaLabel');
    if (label) label.textContent = currentCtaText();
  }

  function toggleVoucher() {
    state.voucherOpen = !state.voucherOpen;
    render();
    if (state.voucherOpen) {
      const input = $('#voucherInput');
      if (input) input.focus();
    } else {
      $('#voucherToggle')?.focus();
    }
  }

  function removeVoucher() {
    state.voucher = null;
    state.voucherOpen = false;
    if (!planById(state.selectedPlanId)) state.selectedPlanId = state.plans[0]?.id || 'hour';
    render();
    const card = $(`.plan-card[data-plan="${state.selectedPlanId}"]`);
    if (card) card.focus();
    else els.title.focus({ preventScroll: true });
  }

  async function applyVoucher() {
    const input = $('#voucherInput');
    const errEl = $('#voucherError');
    const btn = $('#applyVoucher');
    if (!input || !btn) return;
    const code = input.value.trim().toUpperCase();
    clearFieldError(input, errEl);
    if (!code) {
      showFieldError(input, errEl, 'Enter a voucher code first.');
      input.focus();
      return;
    }
    setLoading(btn, true, 'Checking…');
    try {
      const data = await api('/api/vouchers/check', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      state.voucher = data.voucher;
      state.voucherOpen = false;
      state.selectedPlanId = data.voucher.plan.id;
      state.view = 'choose';
      render();
      $('#chooseCta')?.focus();
    } catch (e) {
      setLoading(btn, false);
      showFieldError(input, errEl, e.message);
      input.focus();
      input.select();
    }
  }

  // ── Step 2 · Details ──────────────────────────────────────────────────

  function detailsHTML() {
    const plan = activePlan();
    const isVoucher = !!state.voucher;
    const payWithMpesa = needsMpesa(plan);
    const priceLabel = isVoucher ? 'Free' : plan.price > 0 ? ksh(plan.price) : 'Free';
    const planMeta = isVoucher
      ? `${plan.durationLabel} · ${plan.speed} · voucher ${state.voucher.code}`
      : `${plan.durationLabel} · ${plan.speed}`;
    const cta = isVoucher
      ? 'Redeem voucher & connect'
      : payWithMpesa
        ? `Pay ${ksh(plan.price)} with M-Pesa`
        : 'Connect me';
    const fineprint = payWithMpesa
      ? 'Simulated M-Pesa checkout · no real charge'
      : isVoucher
        ? 'One-time voucher · no payment needed'
        : 'No payment needed for this bundle';

    return `
      <form class="details-form" id="detailsForm" novalidate>
        <button type="button" class="back-link" id="backToChoose">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>
          Change bundle
        </button>

        <div class="summary-strip">
          <div>
            <div class="summary-label">${isVoucher ? 'Voucher applied' : 'Selected bundle'}</div>
            <div class="summary-name">${esc(plan.name)} <span>· ${esc(planMeta)}</span></div>
          </div>
          <div class="summary-price">${esc(priceLabel)}</div>
        </div>

        <div class="field-grid">
          <div class="field">
            <label for="name">Full name</label>
            <input class="input" id="name" name="name" autocomplete="name" placeholder="Brian Otieno" value="${esc(state.form.name)}" aria-describedby="nameErr">
            <p class="field-error" id="nameErr"></p>
          </div>
          <div class="field">
            <label for="email">Email address</label>
            <input class="input" id="email" name="email" type="email" autocomplete="email" inputmode="email" placeholder="brian@example.com" value="${esc(state.form.email)}" aria-describedby="emailErr">
            <p class="field-error" id="emailErr"></p>
          </div>
        </div>

        ${payWithMpesa ? `
        <div class="mpesa-box">
          <div class="mpesa-head">
            <span class="mpesa-badge" aria-hidden="true">M-PESA</span>
            <span class="mpesa-title">Pay with M-Pesa</span>
            <span class="sim-pill">Simulated · no charge</span>
          </div>
          <div class="field">
            <label for="mpesaPhone">M-Pesa phone number</label>
            <input class="input input-phone" id="mpesaPhone" name="mpesaPhone" type="tel" inputmode="tel" autocomplete="tel" placeholder="0712 345 678" value="${esc(state.form.mpesaPhone)}" aria-describedby="mpesaPhoneHelp mpesaPhoneErr">
            <p class="field-hint" id="mpesaPhoneHelp">Safaricom number registered to M-Pesa. We'll send a ${esc(ksh(plan.price))} payment request to your phone.</p>
            <p class="field-error" id="mpesaPhoneErr"></p>
          </div>
          <div class="mpesa-trust">
            <span>${lockSvg()} No card needed</span>
            <span>Instant activation</span>
          </div>
        </div>` : ''}

        <div class="terms-row">
          <input class="checkbox" type="checkbox" id="terms" ${state.form.terms ? 'checked' : ''} aria-describedby="termsErr">
          <span class="terms-copy"><label for="terms">I agree to the</label> <button type="button" class="inline-link" data-policy="terms">Acceptable Use Policy</button> and <button type="button" class="inline-link" data-policy="privacy">Privacy Notice</button>.</span>
        </div>
        <p class="field-error terms-error" id="termsErr"></p>

        <div class="alert" id="formAlert" role="alert"></div>

        <button type="submit" class="btn ${payWithMpesa ? 'btn-mpesa' : 'btn-primary'} btn-lg" id="detailsCta">${esc(cta)}</button>
        <p class="fineprint">${lockSvg()} ${esc(fineprint)}</p>
      </form>`;
  }

  function clearFieldError(input, errEl) {
    if (input) input.classList.remove('invalid');
    if (errEl) {
      errEl.textContent = '';
      errEl.classList.remove('is-visible');
    }
  }

  function showFieldError(input, errEl, message) {
    if (input) input.classList.add('invalid');
    if (errEl) {
      errEl.textContent = message;
      errEl.classList.add('is-visible');
    }
  }

  function clearFormAlert() {
    const el = $('#formAlert');
    if (el) {
      el.textContent = '';
      el.classList.remove('is-visible');
    }
  }

  function applyErrors(errors) {
    Object.entries(FIELD_MAP).forEach(([key, errId]) => {
      const errEl = document.getElementById(errId);
      const input = document.getElementById(key);
      if (errors[key]) showFieldError(input, errEl, errors[key]);
      else clearFieldError(input, errEl);
    });
  }

  function focusFirstError(errors) {
    const key = FIELD_ORDER.find((k) => errors[k]);
    if (key) document.getElementById(key)?.focus();
  }

  function validateDetails() {
    const errors = {};
    const form = state.form;
    const plan = activePlan();

    if (form.name.trim().length < 2) errors.name = 'Please enter your full name.';
    if (!EMAIL_RE.test(form.email.trim())) errors.email = 'Enter a valid email address, like alex@example.com.';

    if (needsMpesa(plan) && !normalizeKePhone(form.mpesaPhone)) {
      const digits = form.mpesaPhone.replace(/\D/g, '');
      errors.mpesaPhone = digits.length < 9
        ? 'Enter your M-Pesa number, like 0712 345 678.'
        : "That doesn't look like a Safaricom M-Pesa number. Use 07… or 01…";
    }
    if (!form.terms) errors.terms = 'Please accept the Acceptable Use Policy to continue.';
    return errors;
  }

  function openDetails() {
    if (!activePlan()) return;
    state.view = 'details';
    render();
    $('#name')?.focus();
  }

  function buildPayload(plan) {
    const payload = {
      name: state.form.name.trim(),
      email: state.form.email.trim(),
      terms: true,
      planId: state.voucher ? undefined : plan.id,
      voucher: state.voucher ? state.voucher.code : undefined,
    };
    if (needsMpesa(plan)) payload.mpesaPhone = state.form.mpesaPhone;
    return payload;
  }

  function submitDetails() {
    const errors = validateDetails();
    applyErrors(errors);
    clearFormAlert();
    if (Object.keys(errors).length) {
      focusFirstError(errors);
      return;
    }
    const plan = activePlan();
    if (!plan) return;
    if (needsMpesa(plan)) {
      state.view = 'paying';
      render();
      $('#mpesaConfirm')?.focus();
      return;
    }
    goConnecting(buildPayload(plan), plan);
  }

  // ── Simulated M-Pesa prompt ───────────────────────────────────────────

  function payingHTML() {
    const plan = activePlan();
    const amount = plan ? ksh(plan.price) : '';
    return `
      <div class="mpesa-pay view-enter">
        <div class="stk-card" role="group" aria-label="Simulated M-Pesa payment prompt">
          <div class="stk-head">
            <span class="stk-brand">
              <span class="mpesa-badge">M-PESA</span>
              <span class="stk-label">Payment request</span>
            </span>
            <span class="stk-amount">${esc(amount)}</span>
          </div>
          <dl class="stk-rows">
            <div><dt>Pay to</dt><dd>LiveConnect Hotspot</dd></div>
            <div><dt>Till</dt><dd>5123456</dd></div>
            <div><dt>From</dt><dd>${esc(state.form.mpesaPhone)}</dd></div>
            <div><dt>For</dt><dd>${esc(plan ? `${plan.name} · ${plan.durationLabel}` : '')}</dd></div>
          </dl>
          <div class="stk-pin">
            <span class="stk-pin-label">Enter M-Pesa PIN</span>
            <span class="pin-dots" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
          </div>
        </div>
        <p class="stk-note">Simulated prompt — no real M-Pesa request is sent and nothing is charged. Tap below to simulate approving it with your PIN.</p>
        <div class="stk-actions">
          <button type="button" class="btn btn-mpesa btn-lg" id="mpesaConfirm">
            <span class="btn-mpesa-word">M-PESA</span>
            <span>Confirm payment · ${esc(amount)}</span>
          </button>
          <button type="button" class="btn btn-ghost" id="mpesaCancel">Cancel and go back</button>
        </div>
      </div>`;
  }

  async function confirmMpesaPayment(btn) {
    const plan = activePlan();
    if (!plan) return;
    setLoading(btn, true, 'Confirming…');
    await goConnecting(buildPayload(plan), plan);
  }

  // ── Step 3 · Connecting ───────────────────────────────────────────────

  function connectingHTML() {
    return `
      <div class="connecting">
        <div class="gate-anim" aria-hidden="true">
          <span class="gate-ring"></span>
          <span class="gate-ring r2"></span>
          <span class="gate-core">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8.8a15 15 0 0 1 19 0"/><path d="M5.8 12.4a10.3 10.3 0 0 1 12.4 0"/><path d="M9.1 16a5.6 5.6 0 0 1 5.8 0"/><circle cx="12" cy="19.2" r="1.1" fill="currentColor" stroke="none"/></svg>
          </span>
        </div>
        <ul class="check-steps" aria-label="Connection steps">
          <li class="is-doing"><span class="tick" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg></span>Confirming your bundle</li>
          <li><span class="tick" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg></span>Registering your device</li>
          <li><span class="tick" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg></span>Activating your session</li>
        </ul>
        <p class="connecting-note">This usually takes less than a second.</p>
      </div>`;
  }

  function setConnectStep(index, mode) {
    const li = $$('.check-steps li', els.screen)[index];
    if (!li) return;
    li.classList.remove('is-doing', 'is-done');
    if (mode === 'doing') li.classList.add('is-doing');
    if (mode === 'done') li.classList.add('is-done');
  }

  function clearConnectTimers() {
    state.connectTimers.forEach((t) => clearTimeout(t));
    state.connectTimers = [];
  }

  async function goConnecting(payload, plan) {
    cleanupLoops();
    state.view = 'connecting';
    render();

    const settled = api('/api/connect', { method: 'POST', body: JSON.stringify(payload) })
      .then((data) => ({ ok: true, data }), (err) => ({ ok: false, err }));

    const timers = state.connectTimers;
    timers.push(setTimeout(() => setConnectStep(0, 'doing'), 120));
    timers.push(setTimeout(() => { setConnectStep(0, 'done'); setConnectStep(1, 'doing'); }, 620));
    timers.push(setTimeout(() => { setConnectStep(1, 'done'); setConnectStep(2, 'doing'); }, 1180));
    timers.push(setTimeout(() => setConnectStep(2, 'done'), 1680));
    const minimum = new Promise((resolve) => {
      timers.push(setTimeout(resolve, 1950));
    });

    const [result] = await Promise.all([settled, minimum]);
    clearConnectTimers();
    if (state.view !== 'connecting') return;

    if (result.ok) {
      state.session = result.data.session;
      state.serverOffset = (result.data.serverTime || Date.now()) - Date.now();
      state.form.terms = false;
      state.view = 'connected';
      render();
      startConnectedLoops();
      els.title.focus({ preventScroll: true });
      return;
    }

    const err = result.err || new Error('Something went wrong. Please try again.');
    const fields = (err.data && err.data.fields) || {};

    if (fields.voucher) {
      state.voucher = null;
      state.voucherOpen = true;
      state.view = 'choose';
      render();
      const input = $('#voucherInput');
      const errEl = $('#voucherError');
      if (input && errEl) {
        showFieldError(input, errEl, fields.voucher);
        input.value = '';
        input.focus();
      }
      return;
    }

    if (err.status === 409 && err.data && err.data.session) {
      state.session = err.data.session;
      state.serverOffset = (err.data.serverTime || Date.now()) - Date.now();
      state.view = 'connected';
      render();
      startConnectedLoops();
      els.title.focus({ preventScroll: true });
      return;
    }

    state.view = 'details';
    render();
    applyErrors(fields);
    const alertEl = $('#formAlert');
    if (alertEl && err.message) {
      alertEl.textContent = err.message;
      alertEl.classList.add('is-visible');
    }
    focusFirstError(fields);
  }

  // ── Connected ─────────────────────────────────────────────────────────

  function sessionReceiptHTML(s) {
    if (s.payment === 'mpesa') {
      return `
        <div class="session-receipt">
          <span class="receipt-tag is-mpesa">M-PESA</span>
          <span class="receipt-copy">${esc(ksh(s.price))} paid${s.mpesaPhone ? ` from ${esc(s.mpesaPhone)}` : ''} · Receipt <strong>${esc(s.mpesaReceipt || '—')}</strong></span>
        </div>`;
    }
    if (s.payment === 'voucher') {
      return `
        <div class="session-receipt">
          <span class="receipt-tag is-voucher">Voucher</span>
          <span class="receipt-copy">${esc(s.voucher || 'Voucher')} applied · ${esc(s.planName)} free</span>
        </div>`;
    }
    return `
      <div class="session-receipt">
        <span class="receipt-tag is-free">Free</span>
        <span class="receipt-copy">${esc(s.planName)} · no payment needed</span>
      </div>`;
  }

  function connectedHTML() {
    const s = state.session;
    const started = timeLabel(s.createdAt);
    const ends = timeLabel(s.expiresAt);
    return `
      <div class="connected">
        <div class="seal" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11"/></svg>
        </div>
        <div class="session-card">
          <div class="session-top">
            <div>
              <div class="session-label">Time remaining</div>
              <div class="countdown" id="countdown">${esc(formatRemaining(s.expiresAt - serverNow()))}</div>
            </div>
            <div class="session-plan">
              <span class="plan-chip">${esc(s.planName)}</span>
              <span class="session-speed">${esc(s.speed)} · ${esc(s.durationLabel)}</span>
            </div>
          </div>
          <div class="progress" id="sessionProgressBar" role="progressbar" aria-label="Time remaining on this bundle" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100">
            <span id="sessionProgress"></span>
          </div>
          <div class="session-meta">
            <div><span>User</span><strong title="${esc(s.name)}">${esc(s.name)}</strong></div>
            <div><span>Device</span><strong>${esc(s.device)} · ${esc(s.os)}</strong></div>
            <div><span>Started</span><strong>${esc(started)}</strong></div>
            <div><span>Ends</span><strong>${esc(ends)}</strong></div>
          </div>
          ${sessionReceiptHTML(s)}
        </div>
        <div class="connected-actions">
          <button type="button" class="btn btn-ghost" id="endSession">End session</button>
        </div>
        <p class="field-error connected-error" id="connectedError" role="alert"></p>
        <p class="hint-line">Session ref ${esc(s.reference)} · Keep this tab open to watch your bundle time.<br>Questions? Call or WhatsApp 0700 000 111.</p>
      </div>`;
  }

  function startConnectedLoops() {
    cleanupLoops();
    tickConnected();
    state.tickTimer = setInterval(tickConnected, 500);
    state.pollTimer = setInterval(pollSession, 6000);
  }

  function cleanupLoops() {
    if (state.tickTimer) { clearInterval(state.tickTimer); state.tickTimer = null; }
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    clearConnectTimers();
  }

  function tickConnected() {
    const s = state.session;
    if (!s || state.view !== 'connected') return;
    const remaining = s.expiresAt - serverNow();
    if (remaining <= 0) {
      s.status = 'expired';
      onSessionClosed();
      return;
    }
    const total = Math.max(1, s.durationMin * 60 * 1000);
    const pct = Math.max(0, Math.min(100, (remaining / total) * 100));
    const cd = $('#countdown');
    if (cd) cd.textContent = formatRemaining(remaining);
    const bar = $('#sessionProgress');
    if (bar) bar.style.width = `${pct.toFixed(1)}%`;
    const pb = $('#sessionProgressBar');
    if (pb) pb.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  function onSessionClosed() {
    cleanupLoops();
    state.view = 'ended';
    render();
    els.title.focus({ preventScroll: true });
  }

  async function pollSession() {
    try {
      const data = await api('/api/session');
      if (typeof data.serverTime === 'number') state.serverOffset = data.serverTime - Date.now();
      if (state.view !== 'connected') return;
      const fresh = data.session;
      const mine = state.session;
      if (!fresh) {
        // The session was reset or vanished server-side.
        state.session = null;
        onSessionClosed();
        return;
      }
      if (fresh.status === 'active' && mine && fresh.id === mine.id) {
        state.session = fresh;
        return;
      }
      state.session = fresh;
      if (fresh.status === 'active') {
        // A different session for this device — rare, just trust the server.
        startConnectedLoops();
      } else {
        onSessionClosed();
      }
    } catch (_) {
      /* Transient network hiccup — keep the local countdown running. */
    }
  }

  async function endSession(btn) {
    const errEl = $('#connectedError');
    if (errEl) errEl.classList.remove('is-visible');
    setLoading(btn, true, 'Ending session…');
    try {
      const data = await api('/api/disconnect', { method: 'POST', body: '{}' });
      const closed = data.session || state.session;
      if (closed) closed.status = 'ended';
      state.session = closed;
      onSessionClosed();
    } catch (e) {
      setLoading(btn, false);
      if (errEl) {
        errEl.textContent = e.message || 'Could not end the session. Please try again.';
        errEl.classList.add('is-visible');
      }
    }
  }

  function endedHTML() {
    const s = state.session;
    const wasEnded = !!(s && s.status === 'ended');
    const when = s ? timeLabel((wasEnded && s.endedAt) || s.expiresAt) : '';
    return `
      <div class="ended">
        <div class="seal is-muted" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>
        </div>
        ${s ? `
        <div class="ended-card">
          <div>
            <div class="ended-plan">${esc(s.planName)}</div>
            <div class="ended-when">${wasEnded ? 'Signed off' : 'Time ran out'}${when ? ` at ${esc(when)}` : ''}</div>
          </div>
        </div>` : ''}
        <button type="button" class="btn btn-primary btn-lg" id="renewBtn">
          <span>Buy a new bundle</span>
          ${arrowSvg()}
        </button>
        <p class="hint-line">Your details are saved for next time. Questions? Call or WhatsApp 0700 000 111.</p>
      </div>`;
  }

  function renew() {
    const prevPlanId = state.session && state.session.planId;
    state.session = null;
    state.voucher = null;
    state.voucherOpen = false;
    state.form.terms = false;
    if (prevPlanId && planById(prevPlanId)) state.selectedPlanId = prevPlanId;
    else if (!planById(state.selectedPlanId)) state.selectedPlanId = state.plans[0]?.id || 'hour';
    state.view = 'choose';
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    els.title.focus({ preventScroll: true });
  }

  // ── Policy dialog ─────────────────────────────────────────────────────

  function openPolicy(kind) {
    const policy = POLICIES[kind] || POLICIES.terms;
    $('#policyTitle').textContent = policy.title;
    $('#policyBody').innerHTML = policy.html;
    const dlg = $('#policyDialog');
    if (dlg && !dlg.open) dlg.showModal();
  }

  function closePolicy() {
    const dlg = $('#policyDialog');
    if (dlg && dlg.open) dlg.close();
  }

  // ── Event wiring ──────────────────────────────────────────────────────

  els.screen.addEventListener('click', (e) => {
    const target = e.target.closest && e.target.closest('button, a, [data-plan]');
    if (!target || !els.screen.contains(target)) return;

    if (target.dataset.plan) {
      selectPlan(target.dataset.plan);
      return;
    }
    if (target.dataset.policy) {
      openPolicy(target.dataset.policy);
      return;
    }

    switch (target.id) {
      case 'voucherToggle': toggleVoucher(); break;
      case 'applyVoucher': applyVoucher(); break;
      case 'removeVoucher': removeVoucher(); break;
      case 'backToChoose': {
        state.view = 'choose';
        render();
        const choice = $(`.plan-card[data-plan="${state.selectedPlanId}"]`);
        if (choice) choice.focus();
        else els.title.focus({ preventScroll: true });
        break;
      }
      case 'endSession': endSession(target); break;
      case 'mpesaConfirm': confirmMpesaPayment(target); break;
      case 'mpesaCancel': {
        state.view = 'details';
        render();
        $('#mpesaPhone')?.focus();
        break;
      }
      case 'renewBtn': renew(); break;
      case 'retryBoot': location.reload(); break;
      default: break;
    }
  });

  els.screen.addEventListener('submit', (e) => {
    const form = e.target;
    if (!form || !form.id) return;
    e.preventDefault();
    if (form.id === 'chooseForm') openDetails();
    else if (form.id === 'detailsForm') submitDetails();
  });

  els.screen.addEventListener('input', (e) => {
    const t = e.target;
    if (!t || !t.id) return;

    switch (t.id) {
      case 'name':
        state.form.name = t.value;
        clearFieldError(t, $('#nameErr'));
        clearFormAlert();
        break;
      case 'email':
        state.form.email = t.value;
        clearFieldError(t, $('#emailErr'));
        clearFormAlert();
        break;
      case 'mpesaPhone': {
        t.value = formatPhoneInput(t.value);
        state.form.mpesaPhone = t.value;
        clearFieldError(t, $('#mpesaPhoneErr'));
        clearFormAlert();
        break;
      }
      case 'terms':
        state.form.terms = t.checked;
        if (t.checked) {
          const err = $('#termsErr');
          if (err) err.classList.remove('is-visible');
        }
        break;
      case 'voucherInput':
        t.value = t.value.toUpperCase().replace(/\s+/g, '');
        clearFieldError(t, $('#voucherError'));
        break;
      default:
        break;
    }
  });

  els.screen.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'terms') {
      state.form.terms = e.target.checked;
      if (e.target.checked) {
        const err = $('#termsErr');
        if (err) err.classList.remove('is-visible');
      }
    }
  });

  els.screen.addEventListener('keydown', (e) => {
    const t = e.target;
    if (!t) return;

    if (t.id === 'voucherInput' && e.key === 'Enter') {
      e.preventDefault();
      applyVoucher();
      return;
    }

    const card = t.closest && t.closest('.plan-card');
    if (!card) return;
    if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(e.key)) return;
    e.preventDefault();
    const cards = $$('.plan-card', els.screen);
    const idx = cards.indexOf(card);
    const dir = (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : -1;
    const next = cards[(idx + dir + cards.length) % cards.length];
    if (next) {
      selectPlan(next.dataset.plan);
      next.focus();
    }
  });

  els.noticeClose.addEventListener('click', () => {
    state.redirectNotice = false;
    els.notice.hidden = true;
    els.title.focus({ preventScroll: true });
  });

  $('#policyClose').addEventListener('click', closePolicy);
  $('#policyDone').addEventListener('click', closePolicy);
  $('#policyDialog').addEventListener('click', (e) => {
    if (e.target === $('#policyDialog')) closePolicy();
  });

  // ── Boot ──────────────────────────────────────────────────────────────

  async function boot() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('redirected') === '1' || params.get('from') === 'detect') {
      state.redirectNotice = true;
      window.history.replaceState(null, '', window.location.pathname);
    }
    try {
      const data = await api('/api/bootstrap');
      state.plans = Array.isArray(data.plans) ? data.plans : [];
      state.device = data.device || state.device;
      if (typeof data.serverTime === 'number') state.serverOffset = data.serverTime - Date.now();
      if (!planById(state.selectedPlanId)) state.selectedPlanId = state.plans[0]?.id || 'hour';

      const s = data.session;
      if (s) {
        state.session = s;
        if (s.status === 'active') {
          state.view = 'connected';
          render();
          startConnectedLoops();
          return;
        }
        state.view = 'ended';
        render();
        return;
      }
      state.view = 'choose';
      render();
    } catch (e) {
      renderBootError(e.message);
    }
  }

  boot();
})();
