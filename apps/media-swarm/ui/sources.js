// Sources dialog: configure Torrentio (all 28 providers & filters) and manually add ANY torrent website.
import {$, make, setText} from './dom.js';

const kindLabels = {
  auto: 'Auto-detect',
  html: 'Website (HTML)',
  stremio: 'Stremio Add-on',
  rss: 'RSS Feed',
  torznab: 'Torznab / Jackett',
  json: 'JSON API'
};

export function createSources({request, act, notify, onChange = () => {}}) {
  let config = null;
  let activeTab = 'torrentio';

  const dialog = $('sources-dialog');

  function badgeCount() {
    if (!config) return 0;
    const tCount = config.torrentio.enabled ? config.torrentio.providers.length : 0;
    const cCount = config.custom.filter(s => s.enabled).length;
    return tCount + cCount;
  }

  function updateSummaryButton() {
    const count = badgeCount();
    const button = $('open-sources');
    if (button) setText(button, count ? `Sources (${count})` : 'Sources');
    const summary = $('settings-sources-summary');
    if (summary && config) {
      const tCount = config.torrentio.enabled ? config.torrentio.providers.length : 0;
      const cCount = config.custom.filter(s => s.enabled).length;
      const parts = [];
      if (tCount) parts.push(`Torrentio (${tCount} site${tCount === 1 ? '' : 's'})`);
      if (cCount) parts.push(`${cCount} custom site${cCount === 1 ? '' : 's'}`);
      setText(summary, parts.join(' · ') || 'None enabled');
    }
  }

  function renderTabs() {
    for (const btn of $('sources-tabs').querySelectorAll('button')) {
      btn.setAttribute('aria-pressed', btn.dataset.tab === activeTab);
    }
    $('sources-pane-torrentio').hidden = activeTab !== 'torrentio';
    $('sources-pane-soulseek').hidden = activeTab !== 'soulseek';
    $('sources-pane-custom').hidden = activeTab !== 'custom';
    if (activeTab === 'soulseek') refreshSoulseek();
  }

  async function refreshSoulseek() {
    const statusEl = $('soulseek-status'), errEl = $('soulseek-error'), outBtn = $('soulseek-signout');
    if (!statusEl) return;
    try {
      const st = await request('soulseek-status');
      if (st?.connected) setText(statusEl, `Connected as ${st.username} — ready to search Soulseek P2P albums.`);
      else if (st?.configured) setText(statusEl, `Saved account: ${st.username} (connects automatically on album search).`);
      else setText(statusEl, 'Not connected — enter any username and password to join Soulseek.');
      if (outBtn) outBtn.hidden = !st?.configured;
      if (st?.username && !$('soulseek-user').value) $('soulseek-user').value = st.username;
      if (errEl) setText(errEl, st?.error ?? '');
    } catch { /* ignore */ }
  }
  if ($('soulseek-form')) {
    $('soulseek-form').onsubmit = async event => {
      event.preventDefault();
      const errEl = $('soulseek-error');
      setText(errEl, '');
      const username = $('soulseek-user').value.trim(), password = $('soulseek-pass').value;
      if (!username || !password) { setText(errEl, 'Enter both a username and password.'); return; }
      const btn = $('soulseek-form').querySelector('button[type=submit]');
      btn.disabled = true;
      setText($('soulseek-status'), 'Connecting to Soulseek...');
      try {
        await request('sources-soulseek', {username, password});
        $('soulseek-pass').value = '';
        await refreshSoulseek();
        notify(`Connected to Soulseek as ${username}`);
      } catch (error) {
        setText(errEl, error.message);
        await refreshSoulseek();
      } finally { btn.disabled = false; }
    };
  }
  if ($('soulseek-signout')) {
    $('soulseek-signout').onclick = async () => {
      await request('sources-soulseek', null).catch(() => {});
      $('soulseek-user').value = ''; $('soulseek-pass').value = '';
      await refreshSoulseek();
      notify('Signed out of Soulseek');
    };
  }

  function renderTorrentio() {
    if (!config) return;
    const {torrentio, catalog} = config;
    const selected = new Set(torrentio.providers);
    $('torrentio-enabled').checked = torrentio.enabled;

    $('torrentio-providers').replaceChildren(...catalog.providers.map(provider => {
      const btn = make('button', {
        type: 'button',
        className: 'provider-pill' + (selected.has(provider.id) ? ' active' : '')
      });
      if (provider.region) btn.append(make('span', {className: 'pill-region', textContent: provider.region}), ' ');
      btn.append(provider.label);
      btn.setAttribute('aria-pressed', selected.has(provider.id));
      btn.onclick = () => {
        if (selected.has(provider.id)) selected.delete(provider.id);
        else selected.add(provider.id);
        saveTorrentio({providers: [...selected]});
      };
      return btn;
    }));

    const allOn = selected.size === catalog.providers.length;
    setText($('torrentio-select-all'), allOn ? 'Deselect All' : 'Select All');
    $('torrentio-select-all').onclick = () => saveTorrentio({providers: allOn ? [] : catalog.providers.map(p => p.id)});

    $('torrentio-sort').replaceChildren(...catalog.sorts.map(s => make('option', {value: s.id, textContent: s.label})));
    $('torrentio-sort').value = torrentio.sort;
    $('torrentio-limit').value = torrentio.limit ?? '';
    $('torrentio-min-seeders').value = torrentio.minSeeders ? String(torrentio.minSeeders) : '';

    const langSet = new Set(torrentio.languages);
    $('torrentio-languages').replaceChildren(...catalog.languages.map(lang => {
      const box = make('input', {type: 'checkbox', checked: langSet.has(lang.id)});
      box.onchange = () => {
        if (box.checked) langSet.add(lang.id); else langSet.delete(lang.id);
        saveTorrentio({languages: [...langSet]});
      };
      return make('label', {className: 'source-check'}, box, make('span', {className: 'pill-region', textContent: lang.region}), make('span', {textContent: lang.label}));
    }));

    const qualSet = new Set(torrentio.excludeQualities);
    $('torrentio-qualities').replaceChildren(...catalog.qualities.map(q => {
      const box = make('input', {type: 'checkbox', checked: qualSet.has(q.id)});
      box.onchange = () => {
        if (box.checked) qualSet.add(q.id); else qualSet.delete(q.id);
        saveTorrentio({excludeQualities: [...qualSet]});
      };
      return make('label', {className: 'source-check'}, box, make('span', {textContent: q.label}));
    }));
  }

  const debridInputs = new Map(); // kept while the dialog redraws, so that a half-typed key is not lost
  function renderDebrid() {
    $('debrid-list').replaceChildren(...(config.debrid ?? []).map(({id, label, set}) => {
      const save = async key => {
        setText($('debrid-error'), '');
        try { config = await request('sources-debrid', id, key); debridInputs.delete(id); render(); onChange(config); $('debrid-list').querySelector(`[data-service="${id}"] :is(input, button)`)?.focus(); }
        catch (error) { setText($('debrid-error'), error.message); }
      };
      const row = (...parts) => { const node = make('li', {}, make('span', {className: 'debrid-name', textContent: label}), ...parts); node.dataset.service = id; return node; };
      if (set) {
        const remove = make('button', {type: 'button', className: 'quiet', textContent: 'Remove key'});
        remove.setAttribute('aria-label', `Remove the ${label} key`);
        remove.onclick = () => save(null);
        return row(make('span', {className: 'debrid-saved', textContent: 'Key saved'}), remove);
      }
      let input = debridInputs.get(id);
      if (!input) {
        input = make('input', {type: 'password', autocomplete: 'off', spellcheck: false, maxLength: 200, placeholder: 'API key'});
        input.setAttribute('aria-label', `${label} API key`);
        debridInputs.set(id, input);
      }
      const submit = () => input.value.trim() ? save(input.value) : input.focus();
      input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); submit(); } };
      const add = make('button', {type: 'button', textContent: 'Save key'}), page = make('button', {type: 'button', className: 'quiet', textContent: 'Find my key'});
      add.setAttribute('aria-label', `Save the ${label} key`); page.setAttribute('aria-label', `Find my ${label} key, opens the browser`);
      add.onclick = submit; page.onclick = () => act(page, () => request('sources-debrid-page', id));
      return row(input, add, page);
    }));
  }

  function renderCustom() {
    if (!config) return;
    const list = $('custom-sources-list');
    $('custom-sources-empty').hidden = config.custom.length > 0;
    list.replaceChildren(...config.custom.map(source => {
      const toggle = make('input', {type: 'checkbox', checked: source.enabled});
      toggle.setAttribute('aria-label', `Enable ${source.name}`);
      toggle.onchange = () => act(null, async () => {
        config = await request('sources-update', source.id, {enabled: toggle.checked});
        render();
        onChange(config);
      });

      const status = make('span', {className: 'source-test-status muted'});
      const testBtn = make('button', {type: 'button', className: 'quiet', textContent: 'Test'});
      testBtn.onclick = () => act(testBtn, async () => {
        setText(status, 'Testing...');
        const res = await request('sources-test', source.id);
        if (res.ok) setText(status, res.count ? `Found ${res.count} torrent${res.count === 1 ? '' : 's'}` : 'Connected (0 results for sample)');
        else setText(status, `Failed: ${res.error}`);
        status.classList.toggle('problem', !res.ok);
      });

      const removeBtn = make('button', {type: 'button', className: 'quiet', textContent: 'Remove'});
      removeBtn.onclick = () => act(removeBtn, async () => {
        config = await request('sources-remove', source.id);
        render();
        onChange(config);
      });

      return make('li', {className: 'custom-source-row'},
        make('label', {className: 'source-toggle'}, toggle),
        make('div', {className: 'custom-source-info'},
          make('div', {className: 'custom-source-head'},
            make('strong', {textContent: source.name}),
            make('span', {className: 'source-kind-badge', textContent: kindLabels[source.kind] ?? source.kind})
          ),
          make('span', {className: 'muted custom-source-url', textContent: source.url}),
          status
        ),
        make('div', {className: 'custom-source-actions'}, testBtn, removeBtn)
      );
    }));
  }

  function renderSettingsCustom() {
    const list = $('settings-custom-list');
    if (!list || !config) return;
    list.replaceChildren(...config.custom.map(source => {
      const toggle = make('input', {type: 'checkbox', checked: source.enabled});
      toggle.setAttribute('aria-label', `Enable ${source.name}`);
      toggle.onchange = () => act(null, async () => {
        config = await request('sources-update', source.id, {enabled: toggle.checked});
        render();
        onChange(config);
      });
      const removeBtn = make('button', {type: 'button', className: 'quiet', textContent: 'Remove'});
      removeBtn.onclick = () => act(removeBtn, async () => {
        config = await request('sources-remove', source.id);
        render();
        onChange(config);
      });
      return make('li', {className: 'settings-custom-row'},
        make('label', {className: 'source-toggle'}, toggle),
        make('div', {className: 'custom-source-info'},
          make('strong', {textContent: source.name}),
          make('span', {className: 'muted custom-source-url', textContent: source.url})
        ),
        removeBtn
      );
    }));
  }

  function render() {
    renderTabs();
    renderTorrentio();
    renderDebrid();
    renderCustom();
    renderSettingsCustom();
    updateSummaryButton();
  }

  async function saveTorrentio(patch) {
    try {
      config = await request('sources-torrentio', patch);
      render();
      onChange(config);
    } catch (error) {
      notify(error.message);
    }
  }

  async function load() {
    try {
      config = await request('sources-get');
      updateSummaryButton();
    } catch { /* ignore on startup */ }
  }

  async function open(tab = null) {
    if (tab) activeTab = tab;
    try {
      config = await request('sources-get');
      setText($('custom-source-error'), '');
      render();
      dialog.showModal();
    } catch (error) {
      notify(error.message);
    }
  }

  for (const btn of $('sources-tabs').querySelectorAll('button')) {
    btn.onclick = () => { activeTab = btn.dataset.tab; renderTabs(); };
  }

  $('torrentio-enabled').onchange = () => saveTorrentio({enabled: $('torrentio-enabled').checked});
  $('torrentio-sort').onchange = () => saveTorrentio({sort: $('torrentio-sort').value});
  $('torrentio-limit').onchange = () => saveTorrentio({limit: $('torrentio-limit').value.trim() === '' ? null : Number($('torrentio-limit').value)});
  $('torrentio-min-seeders').onchange = () => saveTorrentio({minSeeders: $('torrentio-min-seeders').value.trim() === '' ? 0 : Number($('torrentio-min-seeders').value)});

  $('custom-source-form').onsubmit = async event => {
    event.preventDefault();
    const url = $('custom-source-url').value.trim();
    const name = $('custom-source-name').value.trim();
    const kind = $('custom-source-kind').value;
    setText($('custom-source-error'), '');
    if (!url) { setText($('custom-source-error'), 'Enter a website URL.'); $('custom-source-url').focus(); return; }
    try {
      const res = await request('sources-add', {name, url, kind});
      config = res.config;
      $('custom-source-name').value = '';
      $('custom-source-url').value = '';
      $('custom-source-kind').value = 'auto';
      render();
      onChange(config);
    } catch (error) {
      setText($('custom-source-error'), error.message);
    }
  };

  async function addFromSettings() {
    const url = $('settings-custom-url').value.trim();
    const name = $('settings-custom-name').value.trim();
    setText($('settings-custom-error'), '');
    if (!url) { setText($('settings-custom-error'), 'Enter a website URL.'); $('settings-custom-url').focus(); return; }
    try {
      const res = await request('sources-add', {name, url, kind: 'auto'});
      config = res.config;
      $('settings-custom-name').value = '';
      $('settings-custom-url').value = '';
      render();
      onChange(config);
    } catch (error) {
      setText($('settings-custom-error'), error.message);
    }
  }
  $('settings-custom-add-btn').onclick = () => addFromSettings();
  for (const id of ['settings-custom-name', 'settings-custom-url']) {
    $(id).onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); addFromSettings(); } };
  }

  $('sources-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { debridInputs.clear(); setText($('debrid-error'), ''); });

  return {load, open, render: () => { if (config) render(); }, getConfig: () => config};
}
