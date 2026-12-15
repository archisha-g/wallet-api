const STORAGE_KEY = 'pocket.accountIds.v1';
const NAME_STORAGE_KEY = 'pocket.accountNames.v1';
const SAMPLE_STORAGE_KEY = 'pocket.sampleAccounts.v1';
const sampleAccounts = [
  { name: 'Zoya', amount: 10000 },
  { name: 'Kabir', amount: 25000 },
  { name: 'Asha', amount: 50000 },
  { name: 'Ravi', amount: 75000 },
  { name: 'Meera', amount: 100000 },
];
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

function readNames() {
  try {
    const value = JSON.parse(localStorage.getItem(NAME_STORAGE_KEY) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function setAccountName(id, name) {
  const names = readNames();
  names[id] = name;
  localStorage.setItem(NAME_STORAGE_KEY, JSON.stringify(names));
}

function accountName(id) {
  return readNames()[id] || '';
}

function displayAccountName(id) {
  const savedName = accountName(id);
  if (savedName) return savedName;
  const accountIndex = [...accounts.keys()].indexOf(id);
  return `Account ${accountIndex < 0 ? '' : accountIndex + 1}`.trim();
}

function readSamples() {
  try {
    const value = JSON.parse(localStorage.getItem(SAMPLE_STORAGE_KEY) || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function migrateSampleNames() {
  const samples = readSamples();
  const names = readNames();
  for (const [oldName, newName] of [
    ['Archisha', 'Zoya'], ['Steve', 'Kabir'], ['Stark', 'Asha'], ['Peter', 'Ravi'], ['Natasha', 'Meera'],
  ]) {
    const entry = samples[oldName];
    if (!entry) continue;
    if (!samples[newName]) samples[newName] = entry;
    delete samples[oldName];
    if (entry.id) names[entry.id] = newName;
  }
  localStorage.setItem(SAMPLE_STORAGE_KEY, JSON.stringify(samples));
  localStorage.setItem(NAME_STORAGE_KEY, JSON.stringify(names));
}

function money(value) {
  return new Intl.NumberFormat('en-IN').format(value);
}

class ApiError extends Error {
  constructor(status, code, message) {
    super(`${code}: ${message}`);
    this.status = status;
    this.code = code;
  }
}

class NetworkError extends Error {}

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
    throw new ApiError(0, 'LOCAL_FILE', 'open this page from the running server to use the wallet.');
  }

  let response;
  let text;
  try {
    response = await fetch(path, {
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
    });
    text = await response.text();
  } catch {
    throw new NetworkError('The request did not receive a response.');
  }

  let data = null;
  let invalidJson = false;
  if (text.trim()) {
    try { data = JSON.parse(text); }
    catch { invalidJson = true; }
  }
  if (!response.ok) {
    const code = data?.error?.code || (response.status === 503 ? 'DATABASE_BUSY' : `HTTP_${response.status}`);
    const message = data?.error?.message || (invalidJson && response.status >= 500
      ? 'The server returned a non-JSON error response.'
      : '') || response.statusText || 'request failed.';
    throw new ApiError(response.status, code, message);
  }
  if (!text.trim()) throw new ApiError(response.status, 'EMPTY_RESPONSE', 'the server returned an empty response.');
  if (invalidJson) throw new ApiError(response.status, 'INVALID_RESPONSE', 'the server returned a non-JSON response.');
  return data;
}

function showRequestError(error, retrySafe = false, output = null) {
  let message;
  if (error instanceof NetworkError) {
    message = retrySafe
      ? "no response — submitting again is safe, it won't run twice."
      : 'network error — no response came back. check the connection and try again.';
  } else if (error instanceof ApiError) {
    const detail = error.status === 503
      ? 'the database is busy; wait a moment and try again.'
      : error.code === 'ACCOUNT_NOT_FOUND'
        ? 'this account is no longer on this server. Create it again or reload the sample accounts.'
        : error.message.split(': ').slice(1).join(': ') || 'request failed.';
    message = `${error.code}: ${detail}`;
  } else {
    message = error.message || 'Unexpected error. Please check your input and try again.';
  }

  if (output) {
    notice.textContent = '';
    notice.className = 'notice';
    $('#result').hidden = true;
    output.textContent = message;
    output.hidden = false;
  } else {
    showMessage(message, 'error');
  }
}

function forget(id) {
  const ids = readIds().filter(savedId => savedId !== id);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
  const names = readNames();
  delete names[id];
  localStorage.setItem(NAME_STORAGE_KEY, JSON.stringify(names));
  const samples = readSamples();
  for (const [name, entry] of Object.entries(samples)) if (entry?.id === id) delete samples[name];
  localStorage.setItem(SAMPLE_STORAGE_KEY, JSON.stringify(samples));
  accounts.delete(id);
}

function optionsFor(select, prompt) {
  const current = select.value;
  select.replaceChildren(new Option(prompt, ''));
  for (const account of accounts.values()) {
    select.add(new Option(`${displayAccountName(account.id)} · ${money(account.balance)} paise`, account.id));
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
      const identity = document.createElement('span');
      identity.className = 'account-identity';
      const label = document.createElement('strong');
      label.className = 'account-name'; label.textContent = displayAccountName(account.id);
      identity.append(label);
      const balance = document.createElement('span');
      balance.className = 'account-balance'; balance.innerHTML = `${money(account.balance)} <small>paise</small>`;
      const hint = document.createElement('span');
      hint.className = 'account-select-hint'; hint.textContent = 'Click to use as the deposit account';
      row.append(identity, balance, hint);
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
  const raw = String(new FormData(form).get('amount') ?? '').trim();
  if (!raw) throw new Error('Enter an amount in paise.');
  const amount = Number(raw);
  if (!Number.isSafeInteger(amount)) throw new Error('Amount must be a whole number within the safe integer limit.');
  if (amount < 1) throw new Error('Amount must be at least 1 paise.');
  return amount;
}

$('#create-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const name = String(new FormData(form).get('name') || '').trim();
  if (!name) { showMessage('Enter a name for this account.', 'error'); $('#account-name').focus(); return; }
  if (name.length > 40) { showMessage('Account names can be at most 40 characters.', 'error'); $('#account-name').focus(); return; }
  button.disabled = true;
  try {
    const account = await api('/accounts', { method: 'POST' });
    remember(account.id);
    setAccountName(account.id, name);
    accounts.set(account.id, account);
    drawAccounts();
    $('#deposit-account').value = account.id;
    form.reset();
    showMessage(`${name}'s account created. Add a deposit or create another account to make a transfer.`);
    $('#wallet').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) { showRequestError(error); }
  finally { button.disabled = false; }
});

$('#load-samples').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'Preparing sample accounts…';
  try {
    let samples = readSamples();
    for (const sample of sampleAccounts) {
      let entry = samples[sample.name];
      if (entry?.id) {
        try {
          const current = await api(`/accounts/${encodeURIComponent(entry.id)}`);
          accounts.set(current.id, current);
          remember(current.id);
          setAccountName(current.id, sample.name);
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 404)) throw error;
          entry = null;
          delete samples[sample.name];
          localStorage.setItem(SAMPLE_STORAGE_KEY, JSON.stringify(samples));
        }
      }
      if (!entry?.id) {
        const created = await api('/accounts', { method: 'POST' });
        entry = { id: created.id, funded: false };
        samples[sample.name] = entry;
        localStorage.setItem(SAMPLE_STORAGE_KEY, JSON.stringify(samples));
        remember(created.id);
        setAccountName(created.id, sample.name);
        accounts.set(created.id, created);
      }
      if (!entry.funded) {
        const deposited = await api(`/accounts/${encodeURIComponent(entry.id)}/deposits`, {
          method: 'POST', headers: { 'Idempotency-Key': `sample-fund-${entry.id}` },
          body: JSON.stringify({ amount: sample.amount }),
        });
        accounts.set(deposited.id, deposited);
        entry.funded = true;
        localStorage.setItem(SAMPLE_STORAGE_KEY, JSON.stringify(samples));
      }
      drawAccounts();
    }
    showMessage('Five sample accounts are ready with distinct test balances.');
    $('#wallet').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    showRequestError(error);
  } finally {
    button.disabled = false;
    button.innerHTML = 'Load 5 sample accounts <span>✳</span>';
  }
});

$('#deposit-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const errorOutput = $('#deposit-error');
  errorOutput.hidden = true;
  errorOutput.textContent = '';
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
    accounts.set(result.id, result);
    try { await refreshAccount(result.id); } catch (refreshError) {
      if (refreshError instanceof ApiError && refreshError.status === 404) forget(result.id);
    }
    drawAccounts(); form.reset();
    errorOutput.hidden = true;
    showMessage(`Deposit complete — ${money(amount)} paise added.`);
  } catch (error) {
    if (error.status >= 400 && error.status < 500) clearPendingKey('deposit');
    if (error instanceof ApiError && error.status === 404 && $('#deposit-account').value) {
      forget($('#deposit-account').value);
      drawAccounts();
    }
    showRequestError(error, true, errorOutput);
  }
  finally { button.disabled = false; }
});

$('#transfer-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const errorOutput = $('#transfer-error');
  errorOutput.hidden = true;
  errorOutput.textContent = '';
  const button = form.querySelector('button[type="submit"]');
  let from = '';
  let to = '';
  button.disabled = true;
  try {
    from = $('#from-account').value;
    to = $('#to-account').value;
    if (!from || !to) throw new Error('Choose a sender and a receiver.');
    if (from === to) throw new Error('Choose two different accounts.');
    const amount = amountFrom(form);
    const key = idempotencyKey('transfer', { from, to, amount });
    const result = await api('/transfers', {
      method: 'POST', headers: { 'Idempotency-Key': key },
      body: JSON.stringify({ from, to, amount }),
    });
    clearPendingKey('transfer');
    accounts.set(result.from.id, result.from); accounts.set(result.to.id, result.to);
    await Promise.all([result.from.id, result.to.id].map(async id => {
      try { await refreshAccount(id); }
      catch (refreshError) {
        if (refreshError instanceof ApiError && refreshError.status === 404) forget(id);
      }
    }));
    drawAccounts(); form.reset();
    showMessage(`Transfer complete — ${money(amount)} paise moved.`);
    const card = $('#result');
    card.replaceChildren();
    const heading = document.createElement('strong');
    heading.textContent = 'Transfer settled ✓';
    card.append(heading, document.createElement('br'));
    card.append(document.createTextNode(`${money(amount)} paise moved from ${displayAccountName(result.from.id)} to ${displayAccountName(result.to.id)}.`));
    card.append(document.createElement('br'), document.createTextNode('Both balances and the ledger updated together.'));
    card.hidden = false;
    errorOutput.hidden = true;
  } catch (error) {
    if (error.status >= 400 && error.status < 500) clearPendingKey('transfer');
    if (error instanceof ApiError && (error.status === 404 || error.status === 422) && from && to) {
      await Promise.all([from, to].map(async id => {
        try { await refreshAccount(id); }
        catch (refreshError) {
          if (refreshError instanceof ApiError && refreshError.status === 404) forget(id);
        }
      }));
      drawAccounts();
    }
    showRequestError(error, true, errorOutput);
  }
  finally { button.disabled = false; }
});

$('#from-account').addEventListener('change', () => {
  for (const option of [...$('#to-account').options]) option.disabled = option.value !== '' && option.value === $('#from-account').value;
  if ($('#to-account').value === $('#from-account').value) $('#to-account').value = '';
});

async function loadSavedAccounts() {
  let missingAccounts = false;
  let loadError = null;
  await Promise.all(readIds().map(async id => {
    try {
      const account = await api(`/accounts/${encodeURIComponent(id)}`);
      accounts.set(account.id, account);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        forget(id);
        missingAccounts = true;
      } else {
        loadError ||= error;
      }
    }
  }));
  drawAccounts();
  if (missingAccounts) showMessage('Some saved accounts no longer exist on this server. Create them again or reload the sample accounts.', 'error');
  else if (loadError) showRequestError(loadError);
}

drawAccounts();
migrateSampleNames();
loadSavedAccounts();
