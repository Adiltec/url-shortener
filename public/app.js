const $ = (id) => document.getElementById(id);
let key = sessionStorage.getItem('key') ?? '';

async function api(method, path, body) {
  const res = await fetch(`/api/links${path}`, { method, headers: { 'content-type': 'application/json', 'x-api-key': key }, body: body && JSON.stringify(body) });
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

function button(label, onClick) {
  const element = document.createElement('button');
  element.textContent = label;
  element.type = 'button';
  element.className = 'small';
  element.onclick = onClick;
  return element;
}

// textContent and not innerHTML, so an address can never run as HTML.
function row(link) {
  const tr = document.createElement('tr');
  const short = document.createElement('a');
  short.href = link.shortUrl;
  short.textContent = link.shortUrl;
  for (const value of [short, link.url, link.clicks, link.expiresAt ? new Date(link.expiresAt).toLocaleDateString() : 'Never']) {
    tr.insertCell().append(value);
  }
  tr.insertCell().append(
    button('Copy', () => navigator.clipboard.writeText(link.shortUrl).then(() => say('Copied.'))),
    button('Delete', () => confirm(`Delete ${link.shortUrl}?`) && run(() => api('DELETE', `/${link.code}`), 'Deleted.')),
  );
  return tr;
}

const say = (text) => { $('message').textContent = text; };

async function refresh() {
  const { links } = await api('GET', '');
  $('rows').replaceChildren(...links.map(row));
  $('app').hidden = false;
  $('key-form').hidden = true;
}

async function run(work, done) {
  try {
    await work();
    await refresh();
    say(done);
  } catch (error) {
    say(error.message);
  }
}

$('key-form').onsubmit = (event) => {
  event.preventDefault();
  key = $('key').value;
  run(async () => { await api('GET', ''); sessionStorage.setItem('key', key); }, '');
};
$('create').onsubmit = (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const { url, alias, expiresInDays } = Object.fromEntries(new FormData(form));
  run(async () => {
    await api('POST', '', { url, alias: alias || undefined, expiresInDays: expiresInDays ? Number(expiresInDays) : undefined });
    form.reset();
  }, 'Link created.');
};
if (key) run(async () => {}, '');
