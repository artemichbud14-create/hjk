/* ===== HJK Market — клиент ===== */
(function () {
  'use strict';

  /* Зеркало на GitHub Pages хранит файлы на сервере проекта. */
  const API = /\.github\.io$/i.test(location.hostname)
    ? 'https://3000-ic7ycjaixfpuno5r4y9ga.e2b.app'
    : '';

  const MAX_SIZE = 1024 * 1024 * 1024; // 1 ГБ
  const $ = (id) => document.getElementById(id);

  /* ---------- утилиты ---------- */
  function fmtSize(bytes) {
    if (!Number.isFinite(bytes)) return '—';
    const units = ['Б', 'КБ', 'МБ', 'ГБ'];
    let i = 0, v = bytes;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + units[i];
  }
  function fmtDate(ts) {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  }
  function iconFor(type, name) {
    type = type || ''; name = (name || '').toLowerCase();
    if (type.startsWith('image/')) return '🖼️';
    if (type.startsWith('video/')) return '🎬';
    if (type.startsWith('audio/')) return '🎵';
    if (type === 'application/pdf' || name.endsWith('.pdf')) return '📕';
    if (/\.(zip|rar|7z|tar|gz|bz2|xz)$/.test(name)) return '🗜️';
    if (/\.(docx?|odt|rtf)$/.test(name)) return '📘';
    if (/\.(xlsx?|ods)$/.test(name)) return '📊';
    if (/\.(txt|md|log|csv|json|xml|yml|yaml)$/.test(name)) return '📝';
    if (/\.(exe|msi|dmg|apk|deb|app)$/.test(name)) return '⚙️';
    if (/\.(js|ts|py|java|c|cpp|html|css|php|go|rs)$/.test(name)) return '💻';
    return '📄';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (_) { return false; }
  }
  let toastTimer = null;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
  }
  function dlUrl(id) { return API + '/api/publications/' + id + '/download'; }
  function shareUrl(id) {
    return location.origin + location.pathname + '?f=' + id;
  }

  /* ---------- роутинг ?f= ---------- */
  function currentFileId() {
    return new URLSearchParams(location.search).get('f');
  }
  function openFile(id) {
    history.pushState({}, '', '?f=' + id);
    route();
  }
  function goHome() {
    history.pushState({}, '', location.pathname);
    route();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function route() {
    const id = currentFileId();
    if (id) {
      $('view-home').classList.add('hidden');
      $('view-file').classList.remove('hidden');
      showFile(id);
    } else {
      $('view-file').classList.add('hidden');
      $('view-home').classList.remove('hidden');
      loadMarket();
    }
  }
  window.addEventListener('popstate', route);

  /* ---------- статус сервера ---------- */
  async function ping() {
    const badge = $('api-status');
    try {
      const r = await fetch(API + '/api/health', { cache: 'no-store' });
      const d = await r.json();
      if (d.ok) {
        badge.textContent = '● сервер онлайн · до 1 ГБ';
        badge.className = 'badge badge-ok';
        return;
      }
      throw new Error('bad');
    } catch (_) {
      badge.textContent = '● сервер недоступен';
      badge.className = 'badge badge-err';
    }
  }

  /* ---------- выбор файла ---------- */
  let selectedFile = null;
  const dz = $('dropzone');

  ['dragenter', 'dragover'].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) =>
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
  dz.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) setFile(f);
  });
  dz.addEventListener('click', (e) => {
    if (e.target.tagName === 'LABEL') return; // label сам откроет выбор файла
    $('file-input').click();
  });
  $('file-input').addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) setFile(e.target.files[0]);
  });

  function setFile(f) {
    if (f.size > MAX_SIZE) {
      toast('🚫 Слишком большой: ' + fmtSize(f.size) + ' — максимум 1 ГБ');
      return;
    }
    selectedFile = f;
    $('upload-error').classList.add('hidden');
    $('upload-result').classList.add('hidden');
    $('upload-form').classList.remove('hidden');
    $('progress-wrap').classList.add('hidden');
    $('progress-bar').style.width = '0%';
    $('uf-icon').textContent = iconFor(f.type, f.name);
    $('uf-name').textContent = f.name;
    $('uf-name').title = f.name;
    $('uf-size').textContent = fmtSize(f.size) + (f.type ? ' · ' + f.type : ' · без типа');
    $('btn-upload').disabled = false;
    $('btn-upload').innerHTML = '⬆ Опубликовать и получить ссылку';
  }
  function resetForm() {
    selectedFile = null;
    $('file-input').value = '';
    $('upload-form').classList.add('hidden');
    $('upload-result').classList.add('hidden');
    $('upload-error').classList.add('hidden');
    $('uf-desc').value = '';
    dz.classList.remove('hidden');
  }
  function showFormError(msg) {
    const box = $('upload-error');
    box.textContent = msg;
    box.classList.remove('hidden');
  }
  $('uf-clear').addEventListener('click', resetForm);
  $('result-again').addEventListener('click', resetForm);

  /* ---------- загрузка (чанками по 8 МБ) ---------- */
  function updateProgress(sent, total, t0) {
    const pct = total === 0 ? 100 : Math.min(100, (sent / total) * 100);
    $('progress-bar').style.width = pct.toFixed(1) + '%';
    $('progress-label').textContent = 'Загрузка… ' + pct.toFixed(1) + '% (' + fmtSize(sent) + ' из ' + fmtSize(total) + ')';
    const secs = (performance.now() - t0) / 1000;
    if (secs > 1 && sent > 0) {
      $('progress-speed').textContent = fmtSize(sent / secs) + '/с';
    }
  }

  $('upload-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!selectedFile) return;

    const btn = $('btn-upload');
    const errBox = $('upload-error');
    errBox.classList.add('hidden');
    btn.disabled = true;
    btn.textContent = '⏳ Подготовка…';

    let uploadId = null;
    try {
      const init = await fetch(API + '/api/uploads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: selectedFile.name,
          size: selectedFile.size,
          type: selectedFile.type,
          description: $('uf-desc').value,
          author: $('uf-author').value,
          publish: $('uf-publish').checked
        })
      });
      const data = await init.json();
      if (!init.ok) throw new Error(data.error || 'Ошибка сервера');
      uploadId = data.uploadId;
      const chunkSize = data.chunkSize || 8 * 1024 * 1024;

      const total = selectedFile.size;
      const t0 = performance.now();
      $('progress-wrap').classList.remove('hidden');
      updateProgress(0, total, t0);

      let sent = 0, idx = 0;
      for (let off = 0; off < total; off += chunkSize, idx++) {
        const blob = selectedFile.slice(off, Math.min(off + chunkSize, total));
        const r = await fetch(API + '/api/uploads/' + uploadId + '/chunk/' + idx, {
          method: 'POST',
          body: blob,
          headers: { 'Content-Type': 'application/octet-stream' }
        });
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          throw new Error(d.error || 'Ошибка при передаче части файла (#' + (idx + 1) + ')');
        }
        sent += blob.size;
        updateProgress(sent, total, t0);
        btn.textContent = '⏳ Загрузка ' + Math.round((sent / Math.max(total, 1)) * 100) + '%';
      }

      const done = await fetch(API + '/api/uploads/' + uploadId + '/complete', { method: 'POST' });
      const pub = await done.json();
      if (!done.ok) throw new Error(pub.error || 'Не удалось завершить публикацию');

      showResult(pub);
    } catch (err) {
      showFormError(err.message || 'Что-то пошло не так. Попробуй ещё раз.');
      btn.disabled = false;
      btn.innerHTML = '⬆ Опубликовать и получить ссылку';
      $('progress-wrap').classList.add('hidden');
    }
  });

  function showResult(pub) {
    const link = shareUrl(pub.id);
    $('upload-form').classList.add('hidden');
    $('upload-result').classList.remove('hidden');
    $('result-name').textContent = pub.name + ' · ' + fmtSize(pub.size) +
      (pub.publish ? '' : ' · не в магазине (только по ссылке)');
    $('result-link').value = link;
    $('result-open').href = '?f=' + pub.id;
    $('result-download').href = dlUrl(pub.id);
    $('result-copy').onclick = async () => {
      const ok = await copyText(link);
      toast(ok ? '✅ Ссылка скопирована' : '❌ Не удалось скопировать');
    };
    $('upload-result').scrollIntoView({ behavior: 'smooth', block: 'center' });
    ping();
  }

  /* ---------- магазин ---------- */
  let marketItems = [];

  async function loadMarket() {
    const grid = $('market-grid');
    const errBox = $('market-error');
    try {
      const r = await fetch(API + '/api/publications', { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Ошибка');
      marketItems = d.items || [];
      $('market-count').textContent = marketItems.length
        ? marketItems.length + ' файлов · ' + fmtSize(d.bytes || 0)
        : 'пусто';
      errBox.classList.add('hidden');
      renderMarket();
    } catch (err) {
      errBox.textContent = 'Не удалось загрузить магазин: ' + (err.message || '');
      errBox.classList.remove('hidden');
      grid.innerHTML = '';
      $('market-empty').classList.add('hidden');
    }
  }

  function renderMarket() {
    const grid = $('market-grid');
    const q = $('market-search').value.trim().toLowerCase();
    const items = marketItems.filter((it) =>
      !q ||
      (it.name || '').toLowerCase().includes(q) ||
      (it.description || '').toLowerCase().includes(q) ||
      (it.author || '').toLowerCase().includes(q)
    );

    grid.innerHTML = '';
    $('market-empty').classList.toggle('hidden', items.length > 0 || marketItems.length > 0);
    if (marketItems.length > 0 && items.length === 0) {
      $('market-empty').classList.remove('hidden');
      $('market-empty').innerHTML = '🔍 Ничего не найдено по запросу <b>' + esc(q) + '</b>';
      return;
    }

    items.forEach((it) => {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML =
        '<div class="card-top">' +
          '<div class="card-ico">' + iconFor(it.type, it.name) + '</div>' +
          '<div style="min-width:0">' +
            '<div class="card-name" title="' + esc(it.name) + '">' + esc(it.name) + '</div>' +
            '<div class="card-meta">' + fmtSize(it.size) + ' · ' + fmtDate(it.date) + '</div>' +
          '</div>' +
        '</div>' +
        (it.description ? '<div class="card-desc">' + esc(it.description) + '</div>' : '') +
        '<div class="card-meta">👤 ' + esc(it.author || 'Аноним') + ' · ⬇ ' + (it.downloads || 0) + ' скачиваний</div>' +
        '<div class="card-actions">' +
          '<button type="button" class="btn-ghost act-open">📄 Открыть</button>' +
          '<a class="btn-primary act-dl" href="' + dlUrl(it.id) + '" download>⬇ Скачать</a>' +
        '</div>';

      card.addEventListener('click', () => openFile(it.id));
      card.querySelector('.act-dl').addEventListener('click', (e) => e.stopPropagation());
      grid.appendChild(card);
    });
  }
  $('market-search').addEventListener('input', renderMarket);

  /* ---------- страница файла ---------- */
  async function showFile(id) {
    $('file-card').classList.add('hidden');
    $('fc-notfound').classList.add('hidden');
    try {
      const r = await fetch(API + '/api/publications/' + encodeURIComponent(id), { cache: 'no-store' });
      const p = await r.json();
      if (!r.ok) throw new Error(p.error || 'not found');

      const link = shareUrl(p.id);
      const dl = dlUrl(p.id);

      $('fc-icon').textContent = iconFor(p.type, p.name);
      $('fc-name').textContent = p.name;
      $('fc-meta').innerHTML =
        '💾 ' + fmtSize(p.size) + ' · 📅 ' + fmtDate(p.date) +
        ' · 👤 ' + esc(p.author || 'Аноним') + ' · ⬇ ' + (p.downloads || 0) + ' скачиваний' +
        (p.type ? '<br>Тип: ' + esc(p.type) : '');

      const desc = $('fc-desc');
      if (p.description) { desc.textContent = p.description; desc.classList.remove('hidden'); }
      else desc.classList.add('hidden');

      const img = $('fc-preview');
      if ((p.type || '').startsWith('image/') && p.size <= 25 * 1024 * 1024) {
        img.src = dl;
        img.classList.remove('hidden');
      } else {
        img.classList.add('hidden');
        img.removeAttribute('src');
      }

      $('fc-link').value = link;
      $('fc-direct').value = dl;
      $('fc-download').href = dl;

      $('fc-copy').onclick = async () => {
        const ok = await copyText(link);
        toast(ok ? '✅ Ссылка скопирована' : '❌ Не удалось скопировать');
      };
      $('fc-copy-direct').onclick = async () => {
        const ok = await copyText(dl);
        toast(ok ? '✅ Прямая ссылка скопирована' : '❌ Не удалось скопировать');
      };

      $('file-card').classList.remove('hidden');
      window.scrollTo({ top: 0 });
    } catch (_) {
      $('fc-notfound').classList.remove('hidden');
    }
  }

  $('back-btn').addEventListener('click', goHome);

  /* ссылка «Магазин» в шапке: если мы на странице файла — сначала вернуться домой */
  document.querySelector('a[href="#market"]').addEventListener('click', (e) => {
    if (currentFileId()) {
      e.preventDefault();
      goHome();
      setTimeout(() => $('market').scrollIntoView({ behavior: 'smooth' }), 60);
    }
  });
  $('result-open').addEventListener('click', (e) => {
    e.preventDefault();
    const id = $('result-open').getAttribute('href').split('f=')[1];
    if (id) openFile(id);
  });

  /* ---------- старт ---------- */
  ping();
  setInterval(ping, 30000);
  route();
})();
