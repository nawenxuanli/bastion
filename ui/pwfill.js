// Runs in every frame of every page (iframes too: embedded sign-in forms, payment fields), in an isolated world the
// page's own scripts can't reach. Bastion ties what each frame reports to that frame's own site.
// It reports a login when one is submitted (or the password field goes away after one was typed, as sites that sign in
// from script do), so Bastion can offer to save it, and fills a saved login when you pick one from the key button.
// It does the same for addresses and cards: says whether the page has such a form, offers one submitted to be saved,
// and fills one you pick. Saved passwords, addresses and cards never reach the page until you choose to fill one.
const { ipcRenderer } = require('electron');

{
  const shown = (el) => !!el && !el.disabled && el.getClientRects().length > 0;
  // querySelectorAll that also looks inside open shadow roots (sites built from web components keep their inputs there),
  // in document order.
  const deepAll = (root, sel) => {
    const out = [];
    const walk = (r) => { for (const el of r.querySelectorAll('*')) { if (el.matches(sel)) out.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
    walk(root);
    return out;
  };
  // The element an event really came from: inside a shadow root, e.target is the host.
  const origin = (e) => e.composedPath?.()[0] || e.target;
  const passwordField = (root) => deepAll(root, 'input[type="password"]').find(shown);
  // The username is the last visible text/email/tel input before the password field (in its form if it has one).
  const userField = (pw) => {
    const all = deepAll(pw.form || document, 'input');
    const before = all.indexOf(pw) < 0 ? all : all.slice(0, all.indexOf(pw));
    return before.filter((i) => shown(i) && /^(text|email|tel|)$/.test(i.type)).pop() || null;
  };

  // ---------- what a field is for: autocomplete attribute first, then its name / id / placeholder / label ----------
  const TOKENS = {
    name: 'name', 'given-name': 'given', 'family-name': 'family', organization: 'organization',
    'street-address': 'street', 'address-line1': 'line1', 'address-line2': 'line2', 'address-line3': 'line3',
    'address-level2': 'city', 'address-level1': 'state', 'postal-code': 'zip', country: 'country', 'country-name': 'country',
    tel: 'phone', 'tel-national': 'phone', email: 'email',
    'cc-name': 'ccname', 'cc-number': 'ccnumber', 'cc-exp': 'ccexp', 'cc-exp-month': 'ccmonth', 'cc-exp-year': 'ccyear', 'cc-csc': 'csc',
  };
  const GUESSES = [ // first match wins, so the specific ones come first
    ['csc', /cvc|cvv|csc|security.?code|card.?code/],
    ['ccnumber', /card.?num|cc.?num|cardnumber|credit.?card.?(no|number)?$|card.?no\b/],
    ['ccname', /name.?on.?card|card.?holder|cc.?name|card.?name/],
    ['ccmonth', /(exp|expiry|expiration).*(month|mm\b)|cc.?month|card.?month/],
    ['ccyear', /(exp|expiry|expiration).*(year|yy)|cc.?year|card.?year/],
    ['ccexp', /expir|exp.?date|mm.?\/.?yy|cc.?exp/],
    ['email', /e.?mail/],
    ['phone', /phone|mobile|\btel\b|telephone/],
    ['zip', /zip|postal|post.?code/],
    ['city', /city|town|locality|suburb/],
    ['state', /state|province|region|county/],
    ['country', /country/],
    ['line2', /address[\s_-]?(line)?[\s_-]?2(?!\d)|apartment|\bapt\b|suite|unit/], // not "address 123 Main St"
    ['line1', /address|street|addr/],
    ['organization', /company|organi[sz]ation|business/],
    ['given', /first.?name|given.?name|\bfname\b/],
    ['family', /last.?name|surname|family.?name|\blname\b/],
    ['name', /\bname\b|recipient/],
  ];
  const SKIP = /^(password|hidden|submit|button|checkbox|radio|file|image|reset|range|color|date|time|search)$/;
  const labelText = (el) => [el.name, el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.labels?.[0]?.textContent]
    .filter(Boolean).join(' ').toLowerCase();
  function kindOf(el) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) return null;
    if (el instanceof HTMLInputElement && SKIP.test(el.type)) return null;
    for (const t of (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).reverse()) if (TOKENS[t]) return TOKENS[t];
    if (el.type === 'email') return 'email';
    if (el.type === 'tel') return 'phone';
    const text = labelText(el);
    if (!text || /user.?name|login|search|coupon|promo|captcha/.test(text)) return null;
    return GUESSES.find(([, re]) => re.test(text))?.[0] || null;
  }
  const CARD = new Set(['ccnumber', 'ccname', 'ccexp', 'ccmonth', 'ccyear']); // not 'csc': never saved or filled
  const ADDRESS = new Set(['name', 'given', 'family', 'organization', 'street', 'line1', 'line2', 'line3', 'city', 'state', 'zip', 'country', 'phone', 'email']);
  const fieldsIn = (root) => deepAll(root, 'input, select, textarea').filter(shown).map((el) => [el, kindOf(el)]).filter(([, k]) => k);
  // ---------- new passwords: sign-up and change-password forms ----------
  // The password fields that want a new password (a sign-up's password and its confirmation), not a current one.
  function newPasswordFields(root) {
    const pws = deepAll(root, 'input[type="password"]').filter(shown);
    const ac = (el) => (el.getAttribute('autocomplete') || '').toLowerCase();
    const fresh = pws.filter((el) => !ac(el).includes('current-password') && !/current|old|existing/.test(labelText(el)));
    if (!fresh.length) return [];
    if (fresh.some((el) => ac(el).includes('new-password') || /new|confirm|repeat|retype|again|verify|create|choose/.test(labelText(el)))) return fresh;
    if (fresh.length >= 2) return fresh; // a password and its confirmation
    const scope = fresh[0].form || document;
    const buttons = deepAll(scope, 'button, input[type="submit"]').filter(shown).map((b) => (b.value || b.textContent || '').toLowerCase());
    return buttons.some((t) => /sign.?up|register|create|join|get started/.test(t)) ? fresh : [];
  }
  // 4 groups of 4 letters and digits (no look-alikes such as l, 1, O, 0), with dashes: about 93 bits, and it has the
  // upper case letter, digit and symbol most sites ask for. Shorter, without dashes, if the field allows less.
  // shortcut: ignores a field's pattern attribute and unusual rules (e.g. "must contain !"); handle those if sites need it.
  function strongPassword(maxLength) {
    const lower = 'abcdefghijkmnopqrstuvwxyz', upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ', digits = '23456789';
    const all = lower + upper + digits;
    const dashes = !(maxLength > 0 && maxLength < 19);
    if (!dashes && maxLength < 8) return ''; // too short a limit for a strong password: offer none
    const length = dashes ? 16 : maxLength;
    for (;;) {
      const r = crypto.getRandomValues(new Uint32Array(length));
      const chars = [...r].map((n) => all[n % all.length]); // 2^32 % 57: bias under one in 75 million
      const pw = dashes ? [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-') : chars.join('');
      if (/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /[2-9]/.test(pw)) return pw;
    }
  }

  function formsOnPage() {
    const kinds = new Set(fieldsIn(document).map(([, k]) => k));
    const address = ['street', 'line1', 'zip', 'city'].some((k) => kinds.has(k)) && [...kinds].filter((k) => ADDRESS.has(k)).length >= 2;
    return { address, cc: [...kinds].filter((k) => CARD.has(k)), pw: !!passwordField(document), newpw: newPasswordFields(document).length > 0 };
  }

  // ---------- reporting what was submitted ----------
  const valueOf = (el) => (el instanceof HTMLSelectElement ? el.selectedOptions[0]?.textContent.trim() || '' : el.value.trim());
  function collect(root) {
    const v = {};
    for (const [el, k] of fieldsIn(root)) if (!v[k] && valueOf(el)) v[k] = valueOf(el);
    const address = {
      name: v.name || [v.given, v.family].filter(Boolean).join(' '), organization: v.organization,
      street: v.street || [v.line1, v.line2, v.line3].filter(Boolean).join('\n'),
      city: v.city, state: v.state, zip: v.zip, country: v.country, phone: v.phone, email: v.email,
    };
    const exp = v.ccexp || (v.ccmonth && v.ccyear ? `${String(parseInt(v.ccmonth, 10) || v.ccmonth).padStart(2, '0')}/${v.ccyear.slice(-2)}` : '');
    return {
      address: address.street ? address : null,
      card: v.ccnumber || v.ccname || exp ? { number: v.ccnumber || '', name: v.ccname || '', exp } : null, // part of one, with the number in an iframe
    };
  }
  let lastSent = '';
  let lastAf = '';
  let typedPw = null; // the password field typed into, and what it held: { pw, user, password }
  const sendLogin = (user, password) => {
    const key = user + '\0' + password;
    if (key === lastSent) return; // a click and the submit that follows it report the same login once
    lastSent = key;
    typedPw = null;
    ipcRenderer.send('pw-submit', { username: String(user).slice(0, 500), password: String(password).slice(0, 1000) });
  };
  const capture = (root) => {
    root = root || document;
    const af = collect(root);
    if (af.address || af.card || window.frames.length) { // with iframes, card parts may have come from them
      const key = JSON.stringify(af);
      if (key !== lastAf) { lastAf = key; ipcRenderer.send('af-submit', af); }
    }
    const pw = passwordField(root);
    if (!pw?.value) {
      // Two-step logins ask for the username first: remember it for the password page.
      const only = deepAll(root, 'input').filter((i) => shown(i) && /^(text|email)$/.test(i.type) && i.value);
      if (only.length === 1 && /user|mail|login|account|identifier/i.test(only[0].name + only[0].id + only[0].autocomplete + only[0].type)) {
        ipcRenderer.send('pw-user', String(only[0].value).slice(0, 500));
      }
      return;
    }
    sendLogin(userField(pw)?.value || '', pw.value);
  };
  document.addEventListener('submit', (e) => capture(e.target), true);
  // Many sites log in from script instead of submitting the form: catch the button click or Return.
  document.addEventListener('click', (e) => {
    const b = origin(e).closest?.('button, input[type="submit"], input[type="button"], [role="button"]');
    if (b) capture(b.form || document);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && origin(e) instanceof HTMLInputElement) capture(origin(e).form || document);
  }, true);

  // A payment widget's iframe: no submit happens in here, so report each card field as it changes.
  if (window.top !== window) {
    document.addEventListener('change', (e) => {
      const k = kindOf(e.target);
      if (CARD.has(k) && !filling) ipcRenderer.send('af-part', { kind: k, value: valueOf(e.target) });
    }, true);
  }

  // Typing a password: Bastion keeps it (in memory) in case the page then signs in without a submit, click or Return
  // it can see, and navigates away; or, without navigating, removes or hides the password field.
  let filling = false;
  let typedTimer = 0;
  document.addEventListener('input', (e) => {
    const t = origin(e);
    if (filling || !(t instanceof HTMLInputElement)) return;
    const pw = t.type === 'password' ? t : passwordField(t.form || document);
    if (!pw) return;
    typedPw = pw.value ? { pw, user: userField(pw)?.value || '', password: pw.value } : null;
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => ipcRenderer.send('pw-typed', typedPw ? { username: typedPw.user, password: typedPw.password } : null), 300);
  }, true);

  // Set the value the way typing would, so sites built on frameworks notice it.
  const setValue = (el, value) => {
    if (!el || value == null || value === '') return;
    filling = true;
    try {
      if (el instanceof HTMLSelectElement) return pick(el, String(value));
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } finally { filling = false; }
  };
  // A <select>: the option whose value or text matches (case aside), or whose text starts with it.
  function pick(el, value) {
    const want = value.toLowerCase();
    const opts = [...el.options];
    const o = opts.find((x) => x.value.toLowerCase() === want || x.textContent.trim().toLowerCase() === want)
      || opts.find((x) => want.length > 2 && x.textContent.trim().toLowerCase().startsWith(want));
    if (!o) return;
    el.value = o.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  ipcRenderer.on('pw-fill', (_, { username, password }) => {
    const pw = passwordField(document);
    const user = pw ? userField(pw) : deepAll(document, 'input').find((i) => shown(i) && /^(text|email)$/.test(i.type));
    if (username) setValue(user, username);
    if (pw) setValue(pw, password);
    lastSent = (username || '') + '\0' + password; // filled, not new: don't offer to save it again
    typedPw = null;
  });
  // Fill a new strong password into the sign-up form's password fields (and its confirmation). It isn't saved yet:
  // signing up offers to save it like any typed password, also when the site signs up from script.
  ipcRenderer.on('pw-generate', () => {
    const fields = newPasswordFields(document);
    if (!fields.length) return;
    const max = Math.min(...fields.map((el) => (el.maxLength > 0 ? el.maxLength : Infinity)));
    const password = strongPassword(Number.isFinite(max) ? max : 0);
    if (!password) return;
    for (const el of fields) setValue(el, password);
    lastSent = '';
    typedPw = { pw: fields[0], user: userField(fields[0])?.value || '', password };
    ipcRenderer.send('pw-typed', { username: typedPw.user, password });
  });
  ipcRenderer.on('af-fill', (_, { kind, data }) => {
    const all = fieldsIn(document);
    // Fill the form the first matching field belongs to (a checkout page can have a sign-in form too).
    const first = all.find(([, k]) => (kind === 'card' ? CARD : ADDRESS).has(k));
    if (!first) return;
    const scope = first[0].form;
    const fields = all.filter(([el]) => !scope || el.form === scope);
    const has = (k) => fields.some(([, x]) => x === k);
    const values = {};
    if (kind === 'address') {
      const [given, ...rest] = (data.name || '').split(/\s+/);
      const [line1, ...more] = (data.street || '').split('\n');
      Object.assign(values, {
        name: data.name, given, family: rest.join(' '), organization: data.organization,
        street: has('line1') ? line1 : data.street, line1, line2: more.join(', '),
        city: data.city, state: data.state, zip: data.zip, country: data.country, phone: data.phone, email: data.email,
      });
    } else {
      const [mm, yy] = (data.exp || '/').split('/');
      Object.assign(values, { ccnumber: data.number, ccname: data.name, ccmonth: mm, ccyear: yy && `20${yy}`, ccexp: data.exp });
    }
    for (const [el, k] of fields) {
      let v = values[k];
      if (!v) continue;
      if (k === 'ccmonth' && el instanceof HTMLSelectElement) v = [...el.options].find((o) => parseInt(o.value, 10) === +mmOf(data) || parseInt(o.textContent, 10) === +mmOf(data))?.value ?? v;
      if (k === 'ccyear') v = el instanceof HTMLSelectElement ? [...el.options].find((o) => o.value.endsWith(v.slice(-2)) || o.textContent.trim().endsWith(v.slice(-2)))?.value ?? v : el.maxLength === 2 ? v.slice(-2) : v;
      if (k === 'ccexp' && (el.maxLength >= 7 || /yyyy/i.test(el.placeholder || ''))) v = v.replace(/\/(\d\d)$/, '/20$1');
      setValue(el, v);
    }
    lastAf = JSON.stringify(collect(scope || document)); // filled, not new
  });
  const mmOf = (data) => (data.exp || '').split('/')[0];

  // Watch the page: tell Bastion which forms it has (for the key button), and notice a typed-in password field going away.
  let lastForms = '';
  let watchTimer = 0;
  const check = () => {
    const f = JSON.stringify(formsOnPage());
    if (f !== lastForms) { lastForms = f; ipcRenderer.send('af-fields', JSON.parse(f)); }
    if (typedPw && (!typedPw.pw.isConnected || !shown(typedPw.pw))) sendLogin(typedPw.user, typedPw.password);
  };
  const soon = () => { clearTimeout(watchTimer); watchTimer = setTimeout(check, 400); };
  const start = () => {
    check();
    new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'disabled', 'type', 'name', 'id', 'autocomplete', 'placeholder', 'aria-label'] }); // payment widgets label their fields after creating them
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}
