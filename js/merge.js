/*
 * merge.js — Nối nhiều file PDF (và ảnh) thành một PDF, chạy hoàn toàn trên máy.
 *
 * Dùng thư viện pdf-lib (js/vendor/pdf-lib.min.js, giấy phép MIT): trang của file
 * gốc được chép nguyên vẹn (chữ, font, hình vector, chữ ký số dạng hình…) chứ
 * không chụp lại thành ảnh, nên chất lượng và dung lượng giữ như bản gốc.
 *
 * Phần lõi (parseRanges, mergeDocs) không phụ thuộc trình duyệt để chạy test trên Node.
 */
(function (root, factory) {
  var core = factory();
  if (typeof module === 'object' && module.exports) module.exports = core;
  else root.PdfMergeCore = core;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Đọc chuỗi chọn trang kiểu "1-3, 5, 8-" (đánh số từ 1) → mảng chỉ số trang (từ 0).
   * Chuỗi rỗng = tất cả các trang. Hỗ trợ khoảng ngược "5-3" (lấy 5,4,3).
   * Trả về { pages: [...] } hoặc { error: '...' }.
   */
  function parseRanges(text, count) {
    var s = String(text || '').replace(/\s+/g, '').replace(/[–—]/g, '-');
    if (!s) return { pages: range(1, count) };
    var out = [], parts = s.split(/[,;]+/).filter(Boolean);
    for (var i = 0; i < parts.length; i++) {
      var m = /^(\d*)-(\d*)$/.exec(parts[i]), a, b;
      if (m) {
        if (!m[1] && !m[2]) return { error: 'Khoảng "' + parts[i] + '" không hợp lệ' };
        a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : count;
      } else if (/^\d+$/.test(parts[i])) {
        a = b = +parts[i];
      } else {
        return { error: 'Không hiểu "' + parts[i] + '" — ví dụ đúng: 1-3, 5, 8-' };
      }
      if (a < 1 || b < 1 || a > count || b > count) return { error: 'Trang ' + Math.max(a, b) + ' vượt quá số trang (' + count + ')' };
      out = out.concat(a <= b ? range(a, b) : range(b, a).reverse());
    }
    return { pages: out };
  }
  function range(a, b) { var r = []; for (var i = a; i <= b; i++) r.push(i - 1); return r; }

  /**
   * Nối các phần: parts = [{ doc: PDFDocument, pages: [chỉ số] } | { image: {bytes, type:'jpg'|'png', width, height} }]
   * → Uint8Array của PDF mới. Trang ảnh rộng 595pt (A4), cao theo tỉ lệ ảnh, giống bản scan.
   */
  function mergeDocs(PDFLib, parts, title) {
    return PDFLib.PDFDocument.create().then(function (out) {
      var chain = Promise.resolve();
      parts.forEach(function (p) {
        chain = chain.then(function () {
          if (p.doc) {
            return out.copyPages(p.doc, p.pages).then(function (pages) { pages.forEach(function (pg) { out.addPage(pg); }); });
          }
          var img = p.image;
          return (img.type === 'png' ? out.embedPng(img.bytes) : out.embedJpg(img.bytes)).then(function (emb) {
            var w = 595, h = Math.round(595 * emb.height / emb.width);
            out.addPage([w, h]).drawImage(emb, { x: 0, y: 0, width: w, height: h });
          });
        });
      });
      return chain.then(function () {
        if (title) out.setTitle(title);
        out.setProducer('Máy quét tài liệu');
        out.setCreator('Máy quét tài liệu');
        return out.save({ useObjectStreams: true });
      });
    });
  }

  /** Mở PDF; báo lỗi dễ hiểu nếu file có mật khẩu hoặc hỏng. */
  function openPdf(PDFLib, bytes) {
    return PDFLib.PDFDocument.load(bytes, { updateMetadata: false }).catch(function (e) {
      var msg = String(e && e.message || e);
      if (/encrypt/i.test(msg)) throw new Error('File có mật khẩu / bị khoá — hãy mở khoá (in ra PDF) rồi thêm lại');
      throw new Error('Không đọc được file PDF (có thể bị hỏng)');
    });
  }

  return { parseRanges: parseRanges, mergeDocs: mergeDocs, openPdf: openPdf };
});

// -----------------------------------------------------------------------------
// Giao diện (chỉ chạy trong trình duyệt)
// -----------------------------------------------------------------------------
(function () {
  'use strict';
  if (typeof document === 'undefined' || !document.getElementById('stepMerge')) return;
  var Core = window.PdfMergeCore, App = window.ScanApp;
  var $ = function (id) { return document.getElementById(id); };
  var items = [], nextId = 1, libPromise = null, result = null, dragId = null;

  function loadLib() {
    if (window.PDFLib) return Promise.resolve(window.PDFLib);
    if (!libPromise) {
      libPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = 'js/vendor/pdf-lib.min.js';
        s.onload = function () { resolve(window.PDFLib); };
        s.onerror = function () { libPromise = null; reject(new Error('Không tải được thư viện PDF')); };
        document.head.appendChild(s);
      });
    }
    return libPromise;
  }

  function isPdf(f) { return f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''); }
  function isImage(f) { return /^image\//.test(f.type) || /\.(jpe?g|png|heic|heif|webp|gif|bmp)$/i.test(f.name || ''); }

  function open() { App.show('stepMerge'); render(); loadLib().catch(function () {}); }

  /** Thêm file (PDF hoặc ảnh) vào danh sách nối. */
  function addFiles(files) {
    var list = Array.prototype.filter.call(files || [], function (f) { return isPdf(f) || isImage(f); });
    if (!list.length) return;
    open();
    list.forEach(function (f) {
      var it = { id: nextId++, name: f.name || (isPdf(f) ? 'file.pdf' : 'anh.jpg'), size: f.size, kind: isPdf(f) ? 'pdf' : 'image',
        file: f, ranges: '', count: 0, loading: true, error: null };
      items.push(it);
      prepare(it);
    });
    changed();
  }

  /** Thêm các trang vừa quét trong ứng dụng như một file PDF. */
  function addScanned() {
    if (!App.pageCount()) return;
    App.makePdf().then(function (blob) {
      var it = { id: nextId++, name: 'Trang đã quét (' + App.pageCount() + ' trang).pdf', size: blob.size, kind: 'pdf',
        file: blob, ranges: '', count: 0, loading: true, error: null };
      items.push(it);
      prepare(it);
      changed();
    });
  }

  function prepare(it) {
    loadLib().then(function (PDFLib) {
      if (it.kind === 'pdf') {
        return it.file.arrayBuffer().then(function (buf) { return Core.openPdf(PDFLib, new Uint8Array(buf)); })
          .then(function (doc) { it.doc = doc; it.count = doc.getPageCount(); });
      }
      return imageBytes(it.file).then(function (img) { it.image = img; it.count = 1; });
    }).catch(function (e) { it.error = e.message || String(e); })
      .then(function () { it.loading = false; changed(); });
  }

  /** Ảnh JPG/PNG nhúng thẳng; định dạng khác (HEIC, WebP…) đổi sang JPG. Ảnh xoay theo EXIF được dựng lại cho đúng chiều. */
  function imageBytes(file) {
    return App.loadBitmap(file).then(function (bmp) {
      var w = bmp.width, h = bmp.height;
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(bmp, 0, 0);
      var png = file.type === 'image/png';
      return new Promise(function (res) { c.toBlob(res, png ? 'image/png' : 'image/jpeg', 0.92); })
        .then(function (b) { return b.arrayBuffer(); })
        .then(function (buf) { return { bytes: new Uint8Array(buf), type: png ? 'png' : 'jpg', width: w, height: h }; });
    });
  }

  function selection(it) { return it.error || it.loading ? { pages: [] } : Core.parseRanges(it.ranges, it.count); }

  function changed() { result = null; render(); }

  function render() {
    var list = $('mergeList');
    list.innerHTML = '';
    items.forEach(function (it, i) {
      var el = document.createElement('div');
      el.className = 'merge-item' + (it.error ? ' bad' : '');
      el.draggable = true;
      el.dataset.id = it.id;
      var sel = selection(it);
      var meta = it.loading ? 'Đang đọc…' : it.error ? it.error :
        (it.kind === 'image' ? 'Ảnh · 1 trang' : it.count + ' trang') + ' · ' + App.fmtSize(it.size);
      el.innerHTML =
        '<span class="grip" title="Kéo để đổi thứ tự">⋮⋮</span>' +
        '<span class="num">' + (i + 1) + '</span>' +
        '<span class="ficon">' + (it.kind === 'pdf' ? 'PDF' : 'ẢNH') + '</span>' +
        '<div class="fmain"><div class="fname"></div><div class="fmeta"></div></div>' +
        (it.kind === 'pdf' && !it.error && !it.loading
          ? '<label class="frange">Trang <input type="text" inputmode="numeric" placeholder="tất cả" spellcheck="false"></label>' : '') +
        '<span class="fbtns"><button data-act="up" title="Lên">↑</button><button data-act="down" title="Xuống">↓</button>' +
        '<button data-act="del" title="Bỏ khỏi danh sách">✕</button></span>';
      el.querySelector('.fname').textContent = it.name;
      el.querySelector('.fname').title = it.name;
      el.querySelector('.fmeta').textContent = meta + (sel.error ? ' — ' + sel.error :
        (it.ranges && sel.pages ? ' — lấy ' + sel.pages.length + ' trang' : ''));
      if (sel.error) el.classList.add('bad');
      var inp = el.querySelector('.frange input');
      if (inp) {
        inp.value = it.ranges;
        inp.addEventListener('change', function () { it.ranges = inp.value; changed(); });
      }
      el.addEventListener('click', function (e) {
        var act = e.target.getAttribute && e.target.getAttribute('data-act');
        if (act === 'del') items.splice(i, 1);
        else if (act === 'up' && i > 0) items.splice(i - 1, 0, items.splice(i, 1)[0]);
        else if (act === 'down' && i < items.length - 1) items.splice(i + 1, 0, items.splice(i, 1)[0]);
        else return;
        changed();
      });
      // Kéo-thả để sắp xếp (máy tính)
      el.addEventListener('dragstart', function (e) {
        if (e.target.tagName === 'INPUT') { e.preventDefault(); return; }
        dragId = it.id; el.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(it.id));
      });
      el.addEventListener('dragend', function () { dragId = null; el.classList.remove('dragging'); });
      el.addEventListener('dragover', function (e) {
        if (dragId === null) return;
        e.preventDefault(); e.stopPropagation();
        var r = el.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
        el.classList.toggle('drop-before', !after); el.classList.toggle('drop-after', after);
      });
      el.addEventListener('dragleave', function () { el.classList.remove('drop-before', 'drop-after'); });
      el.addEventListener('drop', function (e) {
        if (dragId === null) return;
        e.preventDefault(); e.stopPropagation();
        var r = el.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
        var from = indexOf(dragId); if (from < 0 || dragId === it.id) return;
        var moved = items.splice(from, 1)[0], to = indexOf(it.id) + (after ? 1 : 0);
        items.splice(to, 0, moved);
        dragId = null;
        changed();
      });
      list.appendChild(el);
    });
    $('mergeEmpty').hidden = items.length > 0;
    $('btnMergeScan').hidden = !App.pageCount();
    $('btnMergeScan').textContent = '+ Thêm ' + App.pageCount() + ' trang đã quét';
    $('btnMergeSort').disabled = items.length < 2;
    var ok = readyParts(), total = 0;
    if (ok) ok.forEach(function (p) { total += p.pages ? p.pages.length : 1; });
    $('btnMergeDl').disabled = !ok || !total;
    $('btnMergeShare').disabled = !ok || !total;
    $('mergeInfo').textContent = !items.length ? '' : !ok ? 'Sửa các dòng báo đỏ (hoặc bỏ chúng đi) rồi nối.' :
      items.length + ' file → PDF ' + total + ' trang' + (result ? ' · ' + App.fmtSize(result.size) : '');
  }
  function indexOf(id) { for (var i = 0; i < items.length; i++) if (items[i].id === id) return i; return -1; }

  /** Danh sách phần để nối, hoặc null nếu còn file đang đọc / lỗi. */
  function readyParts() {
    if (!items.length) return null;
    var parts = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i], sel = selection(it);
      if (it.loading || it.error || sel.error) return null;
      if (it.kind === 'pdf') { if (sel.pages.length) parts.push({ doc: it.doc, pages: sel.pages }); }
      else parts.push({ image: it.image });
    }
    return parts;
  }

  function outName() {
    var first = items[0] && items[0].name.replace(/\.[^.]+$/, '');
    return (items.length === 1 ? first : 'noi-' + App.stamp()) + (items.length === 1 && items[0].ranges ? '-trich' : '') + '.pdf';
  }

  function build() {
    if (result) return Promise.resolve(result);
    var parts = readyParts();
    if (!parts) return Promise.reject(new Error('Chưa sẵn sàng'));
    $('mergeBusy').hidden = false;
    return loadLib().then(function (PDFLib) { return Core.mergeDocs(PDFLib, parts, null); })
      .then(function (bytes) { result = new Blob([bytes], { type: 'application/pdf' }); render(); return result; })
      .catch(function (e) { alert('Nối PDF lỗi: ' + (e.message || e)); throw e; })
      .then(function (r) { $('mergeBusy').hidden = true; return r; }, function (e) { $('mergeBusy').hidden = true; throw e; });
  }

  function init() {
    $('btnMergeOpen').onclick = open;
    $('btnPagesMerge').onclick = function () { open(); if (!items.some(function (x) { return /^Trang đã quét/.test(x.name); })) addScanned(); };
    $('btnMergeBack').onclick = function () { App.show(App.pageCount() ? 'stepPages' : 'stepPick'); };
    $('mergeInput').addEventListener('change', function (e) { addFiles(e.target.files); e.target.value = ''; });
    $('btnMergeScan').onclick = addScanned;
    $('btnMergeSort').onclick = function () {
      items.sort(function (a, b) { return a.name.localeCompare(b.name, 'vi', { numeric: true, sensitivity: 'base' }); });
      changed();
    };
    $('btnMergeClear').onclick = function () { items = []; changed(); };
    $('btnMergeDl').onclick = function () { build().then(function (b) { App.download(b, outName()); }, function () {}); };
    // Chia sẻ cần dựng sẵn file (iOS chỉ mở bảng chia sẻ ngay trong cú bấm).
    $('btnMergeShare').onclick = function () {
      if (result) App.shareFile(result, outName(), 'application/pdf', 'PDF đã nối');
      else build().then(function () { $('mergeInfo').textContent += ' — đã nối xong, bấm Chia sẻ lần nữa'; }, function () {});
    };
  }

  init();
  window.PdfMerge = { addFiles: addFiles, open: open, isPdf: isPdf };
})();
