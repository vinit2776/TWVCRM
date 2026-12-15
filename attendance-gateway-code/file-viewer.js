// In-app viewer for uploaded files (medical certificates, field trip photos, employee
// documents). Opening them in a new tab shows the bare file with nothing around it, and
// the installed app has no tab bar, so there was no way to close it.
//
// A page opts in by rendering its links with fileLinkAttrs(); pageShell then adds
// fileViewerHtml() once. The link keeps its real href, so opening it in a new tab still
// works, as does a browser too old for <dialog>.
const { t } = require('./i18n');

// PDF.js is served from our own domain: many phone browsers can't show a PDF inside a
// page, and these files must not go through anyone else's server. The version is in the
// path so the files can be cached for good. Legacy build, for older phones.
const PDFJS_PATH = '/pdfjs-4.10.38/';
const PDFJS_FILES = ['pdf.min.js', 'pdf.worker.min.js'];

const escapeAttr = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function fileLinkAttrs(href, title, subtitle) {
  return `href="${escapeAttr(href)}" target="_blank" rel="noopener" data-file-viewer="${escapeAttr(title)}" data-file-subtitle="${escapeAttr(subtitle)}"`;
}

function fileViewerHtml(lang) {
  const text = key => escapeAttr(t(lang, key));
  return `
    <style>
      #fileViewer { border: 0; padding: 0; background: #fff; color: #1B2430; border-radius: 12px; width: min(760px, calc(100vw - 32px)); height: min(900px, calc(100vh - 32px)); max-width: none; max-height: none; overflow: hidden; }
      #fileViewer[open] { display: flex; flex-direction: column; }
      #fileViewer::backdrop { background: rgba(15,20,25,0.6); }
      #fileViewer .fv-bar { display: flex; align-items: center; gap: 12px; padding: 8px 8px 8px 16px; border-bottom: 1px solid #E1E5E9; }
      #fileViewer .fv-names { flex: 1; min-width: 0; }
      #fileViewer .fv-names > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #fvTitle { font-weight: 700; }
      #fvSubtitle { font-size: 0.85em; color: #5F6B78; }
      #fvClose { width: 44px; height: 44px; flex: none; border: 0; border-radius: 10px; background: #EEF1F4; color: #1B2430; font-size: 20px; padding: 0; cursor: pointer; }
      #fvClose:focus-visible { outline: 2px solid #1565C0; }
      #fvBody { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; background: #E6E9ED; padding: 16px; text-align: center; }
      #fvBody img { max-width: 100%; height: auto; }
      #fvBody .fv-page { background: #fff; margin: 0 auto 16px; }
      #fvBody .fv-page canvas { display: block; width: 100%; height: 100%; }
      #fvBody p { color: #4C5A68; margin: 40px 0 12px; }
      @media (max-width: 600px) {
        #fileViewer { width: 100vw; height: 100vh; height: 100dvh; border-radius: 0; margin: 0; }
        #fileViewer .fv-bar { padding-top: calc(8px + env(safe-area-inset-top)); }
        #fvBody { padding: 8px 8px calc(8px + env(safe-area-inset-bottom)); }
      }
    </style>
    <dialog id="fileViewer" aria-labelledby="fvTitle">
      <div class="fv-bar">
        <div class="fv-names"><div id="fvTitle"></div><div id="fvSubtitle"></div></div>
        <button type="button" id="fvClose" aria-label="${text('viewer.close')}" title="${text('viewer.close')}">&#10005;</button>
      </div>
      <div id="fvBody" tabindex="-1" data-loading="${text('viewer.loading')}" data-failed="${text('viewer.failed')}" data-open="${text('viewer.open_tab')}"></div>
    </dialog>
    <script>${CLIENT_SCRIPT}</script>`;
}

const CLIENT_SCRIPT = `
    (function () {
      var dlg = document.getElementById('fileViewer');
      var body = document.getElementById('fvBody');
      if (!dlg.showModal) return; // links open in a new tab, as before
      var stop = null;      // cancels the load and frees the file now showing
      var leaving = false;  // between closing and the browser dropping our history entry

      function isOurs() { return !!(history.state && history.state.fileViewer); }
      // Reloading with a file open leaves our history entry behind without a viewer.
      if (isOurs()) history.replaceState(null, '');

      function message(text, href) {
        body.textContent = '';
        var p = document.createElement('p');
        p.textContent = text;
        body.appendChild(p);
        if (!href) return;
        var a = document.createElement('a');
        a.href = href; a.target = '_blank'; a.rel = 'noopener'; a.textContent = body.dataset.open;
        body.appendChild(a);
      }

      async function showPdf(data, signal, cleanups) {
        var pdfjs = await import('${PDFJS_PATH}pdf.min.js');
        pdfjs.GlobalWorkerOptions.workerSrc = '${PDFJS_PATH}pdf.worker.min.js';
        if (signal.aborted) return;
        var task = pdfjs.getDocument({ data: data, isEvalSupported: false });
        cleanups.push(function () { task.destroy(); });
        var pdf = await task.promise;
        var first = (await pdf.getPage(1)).getViewport({ scale: 1 });
        if (signal.aborted) return;
        body.textContent = '';
        var width = Math.min(body.clientWidth - 16, 720);
        // Pages are drawn as they come near the screen and dropped when they leave it:
        // phones run out of canvas memory on a long document.
        var watcher = new IntersectionObserver(function (entries) {
          entries.forEach(function (e) {
            var el = e.target;
            el.near = e.isIntersecting;
            if (!el.near) { el.textContent = ''; } else if (!el.firstChild) { draw(el); }
          });
        }, { root: body, rootMargin: '600px 0px' });
        cleanups.push(function () { watcher.disconnect(); });
        async function draw(el) {
          var canvas = document.createElement('canvas');
          el.appendChild(canvas);
          try {
            var page = await pdf.getPage(el.pageNumber);
            var base = page.getViewport({ scale: 1 });
            el.style.height = width * base.height / base.width + 'px';
            if (signal.aborted || canvas.parentNode !== el) return;
            var density = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
            var view = page.getViewport({ scale: width / base.width * density });
            canvas.width = view.width; canvas.height = view.height;
            await page.render({ canvasContext: canvas.getContext('2d'), viewport: view }).promise;
          } catch (err) {
            if (!signal.aborted) { console.error('PDF page failed', err); el.textContent = body.dataset.failed; }
          }
        }
        for (var n = 1; n <= pdf.numPages; n++) {
          var el = document.createElement('div');
          el.className = 'fv-page';
          el.pageNumber = n;
          el.style.width = width + 'px';
          el.style.height = width * first.height / first.width + 'px';
          body.appendChild(el);
          watcher.observe(el);
        }
      }

      async function load(href, title) {
        var abort = new AbortController(), signal = abort.signal, cleanups = [];
        stop = function () { abort.abort(); cleanups.forEach(function (fn) { fn(); }); };
        message(body.dataset.loading);
        try {
          var res = await fetch(href, { signal: signal });
          var type = (res.headers.get('Content-Type') || '').split(';')[0];
          // An expired session answers with the login page, not a file.
          if (!res.ok || (type !== 'application/pdf' && type.indexOf('image/') !== 0)) throw new Error('not a file: ' + res.status + ' ' + type);
          if (type === 'application/pdf') {
            await showPdf(new Uint8Array(await res.arrayBuffer()), signal, cleanups);
          } else {
            var url = URL.createObjectURL(await res.blob());
            cleanups.push(function () { URL.revokeObjectURL(url); });
            var img = new Image();
            img.alt = title;
            img.src = url;
            await img.decode();
            if (signal.aborted) return URL.revokeObjectURL(url);
            body.textContent = '';
            body.appendChild(img);
          }
        } catch (err) {
          if (signal.aborted) return;
          console.error('File viewer', err);
          message(body.dataset.failed, href);
        }
      }

      document.addEventListener('click', function (e) {
        var link = e.target.closest && e.target.closest('a[data-file-viewer]');
        if (!link || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (dlg.open || leaving) return;
        document.getElementById('fvTitle').textContent = link.dataset.fileViewer;
        document.getElementById('fvSubtitle').textContent = link.dataset.fileSubtitle;
        // Gives the phone's Back button something to close, instead of leaving the page.
        history.pushState({ fileViewer: true }, '');
        document.documentElement.style.overflow = 'hidden';
        dlg.showModal();
        body.scrollTop = 0;
        load(link.href, link.dataset.fileViewer);
      });
      document.getElementById('fvClose').addEventListener('click', function () { dlg.close(); });
      dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });
      // Every way out (X, Esc, outside, Back) ends here.
      dlg.addEventListener('close', function () {
        if (stop) { stop(); stop = null; }
        body.textContent = '';
        document.documentElement.style.overflow = '';
        if (isOurs()) { leaving = true; history.back(); }
      });
      window.addEventListener('popstate', function () {
        leaving = false;
        if (dlg.open) dlg.close();
        else if (isOurs()) history.replaceState(null, ''); // Forward, after closing
      });
    })();
    `;

module.exports = { fileLinkAttrs, fileViewerHtml, PDFJS_PATH, PDFJS_FILES };
