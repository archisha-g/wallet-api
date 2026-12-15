const STORAGE_KEY = 'pocket.accountIds.v1';
const accounts = new Map();
const pendingKeys = { deposit: null, transfer: null };
const $ = (selector) => document.querySelector(selector);
const accountList = $('#accounts');
const notice = $('#notice');

function readIds() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(value) ? value.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

function remember(id) {
  const ids = new Set(readIds());
  ids.add(id);
  localStorage.setItem(STORAGE_KEY, JSON.stringify([...ids]));
}

function money(value) {
  return new Intl.NumberFormat('en-IN').format(value);
}

function idempotencyKey(formName, inputs) {
  const signature = JSON.stringify(inputs);
  if (!pendingKeys[formName] || pendingKeys[formName].signature !== signature) {
    pendingKeys[formName] = { signature, key: crypto.randomUUID() };
  }
  return pendingKeys[formName].key;
}

function clearPendingKey(formName) {
  pendingKeys[formName] = null;
}

function clearKeyOnInput(formName, form) {
  for (const eventName of ['input', 'change']) {
    form.addEventListener(eventName, event => {
      if (event.target.matches('input, select')) clearPendingKey(formName);
    });
  }
}

clearKeyOnInput('deposit', $('#deposit-form'));
clearKeyOnInput('transfer', $('#transfer-form'));

async function api(path, options = {}) {
  if (location.protocol === 'file:') {
    throw new Error('For live wallet actions, start the server with `npm start` and open http://localhost:3000.');
  }
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data?.error?.message || `Request failed (${response.status})`), {
      status: response.status,
    });
  }
  return data;
}

function optionsFor(select, prompt) {
  const current = select.value;
  select.replaceChildren(new Option(prompt, ''));
  for (const account of accounts.values()) {
    select.add(new Option(`${account.id} · ${money(account.balance)} paise`, account.id));
  }
  if (accounts.has(current)) select.value = current;
}

function drawAccounts() {
  const list = [...accounts.values()];
  $('#account-count').textContent = `${String(list.length).padStart(2, '0')} ACCOUNT${list.length === 1 ? '' : 'S'}`;
  $('#total-balance').innerHTML = `${money(list.reduce((sum, account) => sum + account.balance, 0))} <small>paise</small>`;
  if (!list.length) {
    accountList.innerHTML = '<div class="empty-state"><span class="empty-icon">＋</span><b>No accounts yet</b><span>Create one to start moving money.</span></div>';
  } else {
    accountList.replaceChildren(...list.map(account => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'account-row';
      row.dataset.id = account.id;
      row.style.cssText = 'width:100%;text-align:left;color:inherit;font:inherit;background:transparent;border:0';
      const id = document.createElement('span');
      id.className = 'account-id'; id.textContent = account.id;
      const balance = document.createElement('span');
      balance.className = 'account-balance'; balance.innerHTML = `${money(account.balance)} <small>paise</small>`;
      const hint = document.createElement('span');
      hint.className = 'account-select-hint'; hint.textContent = 'Click to use as the deposit account';
      row.append(id, balance, hint);
      row.addEventListener('click', () => { $('#deposit-account').value = account.id; document.querySelectorAll('.account-row').forEach(item => item.classList.toggle('selected', item === row)); });
      return row;
    }));
  }
  optionsFor($('#deposit-account'), 'Select an account');
  optionsFor($('#from-account'), 'Choose sender');
  optionsFor($('#to-account'), 'Choose receiver');
  const from = $('#from-account');
  const to = $('#to-account');
  for (const option of [...to.options]) option.disabled = option.value !== '' && option.value === from.value;
}

async function refreshAccount(id) {
  const account = await api(`/accounts/${encodeURIComponent(id)}`);
  accounts.set(account.id, account);
  drawAccounts();
}

function showMessage(message, kind = 'success') {
  notice.textContent = message;
  notice.className = `notice ${kind}`;
  $('#result').hidden = true;
}

function amountFrom(form) {
  const amount = Number(new FormData(form).get('amount'));
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Enter a positive whole number of paise.');
  return amount;
}

$('#create-account').addEventListener('click', async () => {
  const button = $('#create-account');
  button.disabled = true;
  try {
    const account = await api('/accounts', { method: 'POST' });
    remember(account.id);
    accounts.set(account.id, account);
    drawAccounts();
    $('#deposit-account').value = account.id;
    showMessage('Account created. Add a deposit or create another account to make a transfer.');
    $('#wallet').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) { showMessage(error.message, 'error'); }
  finally { button.disabled = false; }
});

$('#deposit-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const id = $('#deposit-account').value;
    if (!id) throw new Error('Choose an account to deposit into.');
    const amount = amountFrom(form);
    const key = idempotencyKey('deposit', { id, amount });
    const result = await api(`/accounts/${encodeURIComponent(id)}/deposits`, {
      method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ amount }),
    });
    clearPendingKey('deposit');
    accounts.set(result.id, result); drawAccounts(); form.reset();
    showMessage(`Deposit complete — ${money(amount)} paise added.`);
  } catch (error) {
    if (error instanceof TypeError) {
      showMessage("no response — submitting again is safe, it won't run twice.", 'error');
    } else {
      if (error.status >= 400 && error.status < 500) clearPendingKey('deposit');
      showMessage(error.message, 'error');
    }
  }
  finally { button.disabled = false; }
});

$('#transfer-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const from = $('#from-account').value;
    const to = $('#to-account').value;
    const amount = amountFrom(form);
    if (!from || !to) throw new Error('Choose a sender and a receiver.');
    if (from === to) throw new Error('Choose two different accounts.');
    const key = idempotencyKey('transfer', { from, to, amount });
    const result = await api('/transfers', {
      method: 'POST', headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ from, to, amount }),
    });
    clearPendingKey('transfer');
    accounts.set(result.from.id, result.from); accounts.set(result.to.id, result.to); drawAccounts(); form.reset();
    showMessage(`Transfer complete — ${money(amount)} paise moved.`);
    const card = $('#result');
    card.innerHTML = `<strong>Transfer settled ✓</strong><br>${money(amount)} paise moved from <code>${result.from.id}</code> to <code>${result.to.id}</code>. Both balances and the ledger updated together.`;
    card.hidden = false;
  } catch (error) {
    if (error instanceof TypeError) {
      showMessage("no response — submitting again is safe, it won't run twice.", 'error');
    } else {
      if (error.status >= 400 && error.status < 500) clearPendingKey('transfer');
      showMessage(error.message, 'error');
    }
  }
  finally { button.disabled = false; }
});

$('#from-account').addEventListener('change', () => {
  for (const option of [...$('#to-account').options]) option.disabled = option.value !== '' && option.value === $('#from-account').value;
  if ($('#to-account').value === $('#from-account').value) $('#to-account').value = '';
});

async function loadSavedAccounts() {
  await Promise.all(readIds().map(async id => {
    try { const account = await api(`/accounts/${encodeURIComponent(id)}`); accounts.set(account.id, account); }
    catch { /* A removed or reset local database should not prevent creating new accounts. */ }
  }));
  drawAccounts();
}

drawAccounts();
loadSavedAccounts();
