/*
 * Kiểm thử tính năng nối PDF (public/js/merge.js) bằng các PDF tự tạo.
 * Chạy: npm test
 */
'use strict';
var assert = require('assert');
var PDFLib = require('../public/js/vendor/pdf-lib.min.js');
var M = require('../public/js/merge.js');
var buildPdf = require('../public/js/pdf.js').buildPdf;

var failed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(function () { console.log('✓ ' + name); },
    function (e) { failed++; console.log('✗ ' + name + ': ' + (e && e.message || e)); });
}

/** PDF có chữ thật: mỗi trang in "<tag> trang k". */
function textPdf(tag, n, size, opts) {
  return PDFLib.PDFDocument.create().then(function (d) {
    return d.embedFont(PDFLib.StandardFonts.Helvetica).then(function (font) {
      for (var k = 1; k <= n; k++) {
        var p = d.addPage(size || [595, 842]);
        p.drawText(tag + ' trang ' + k, { x: 50, y: 700, size: 24, font: font });
        if (opts && opts.rotate) p.setRotation(PDFLib.degrees(90));
      }
      return d.save({ useObjectStreams: !!(opts && opts.objStreams) });
    });
  });
}
function load(bytes) { return M.openPdf(PDFLib, bytes); }
function pageTexts(bytes) {
  // Lấy lại chuỗi đã vẽ trong mỗi trang (pdf-lib ghi chữ dạng hex <...> Tj).
  return PDFLib.PDFDocument.load(bytes).then(function (d) {
    return d.getPages().map(function (p) {
      var c = p.node.Contents(), arr = c instanceof PDFLib.PDFArray ? c.asArray().map(function (r) { return d.context.lookup(r); }) : [c];
      var raw = arr.map(function (s) {
        var b = s.getContents();
        try { b = PDFLib.decodePDFRawStream(s).decode(); } catch (e) { /* không nén */ }
        return Buffer.from(b).toString('latin1');
      }).join('\n');
      var m = /<([0-9A-Fa-f]+)>\s*Tj/.exec(raw);
      return m ? Buffer.from(m[1], 'hex').toString('latin1') : '';
    });
  });
}

var tests = [];
tests.push(check('đọc chuỗi chọn trang', function () {
  assert.deepStrictEqual(M.parseRanges('', 4).pages, [0, 1, 2, 3]);
  assert.deepStrictEqual(M.parseRanges(' 1-3, 5 ', 6).pages, [0, 1, 2, 4]);
  assert.deepStrictEqual(M.parseRanges('5-', 7).pages, [4, 5, 6]);
  assert.deepStrictEqual(M.parseRanges('-2', 7).pages, [0, 1]);
  assert.deepStrictEqual(M.parseRanges('3-1', 5).pages, [2, 1, 0]);
  assert.deepStrictEqual(M.parseRanges('2;2–3', 5).pages, [1, 1, 2]);
  assert.ok(M.parseRanges('9', 5).error);
  assert.ok(M.parseRanges('0', 5).error);
  assert.ok(M.parseRanges('a-b', 5).error);
  assert.ok(M.parseRanges('-', 5).error);
}));

tests.push(check('nối 3 file PDF có chữ, giữ đúng thứ tự, khổ giấy, xoay trang và chữ', function () {
  return Promise.all([
    textPdf('A', 2), textPdf('B', 3, [842, 595], { objStreams: true }), textPdf('C', 1, [612, 792], { rotate: true })
  ]).then(function (src) {
    return Promise.all(src.map(load)).then(function (docs) {
      return M.mergeDocs(PDFLib, [
        { doc: docs[0], pages: M.parseRanges('', 2).pages },
        { doc: docs[1], pages: M.parseRanges('3,1', 3).pages },
        { doc: docs[2], pages: [0] }
      ]);
    });
  }).then(function (out) {
    return PDFLib.PDFDocument.load(out).then(function (d) {
      var sizes = d.getPages().map(function (p) { var s = p.getSize(); return s.width + 'x' + s.height + '@' + p.getRotation().angle; });
      assert.deepStrictEqual(sizes, ['595x842@0', '595x842@0', '842x595@0', '842x595@0', '612x792@90']);
      return pageTexts(out);
    }).then(function (t) {
      assert.deepStrictEqual(t, ['A trang 1', 'A trang 2', 'B trang 3', 'B trang 1', 'C trang 1']);
    });
  });
}));

tests.push(check('nối PDF quét của ứng dụng (ảnh JPEG) với PDF khác + thêm ảnh', function () {
  var Jimp = require('jimp'), jpg;
  return new Jimp(200, 100, 0xffffffff).getBufferAsync(Jimp.MIME_JPEG).then(function (b) {
    jpg = b;
    var scan = buildPdf([{ jpeg: new Uint8Array(jpg), width: 200, height: 100 }]);
    return scan.arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
  }).then(function (scanBytes) {
    return Promise.all([load(scanBytes), textPdf('X', 1).then(load)]);
  }).then(function (docs) {
    return M.mergeDocs(PDFLib, [{ doc: docs[0], pages: [0] }, { doc: docs[1], pages: [0] },
      { image: { bytes: new Uint8Array(jpg), type: 'jpg' } }]);
  }).then(function (out) { return PDFLib.PDFDocument.load(out); }).then(function (d) {
    assert.strictEqual(d.getPageCount(), 3);
    var s = d.getPages()[2].getSize();
    assert.strictEqual(s.width, 595); assert.strictEqual(s.height, Math.round(595 / 2));
  });
}));

tests.push(check('báo lỗi rõ ràng với file có mật khẩu / file hỏng', function () {
  return textPdf('E', 1).then(function (b) {
    // Giả một PDF mã hoá: thêm /Encrypt vào trailer
    var s = Buffer.from(b).toString('latin1').replace(/trailer\s*<</, 'trailer\n<<\n/Encrypt 1 0 R');
    return load(new Uint8Array(Buffer.from(s, 'latin1'))).then(function () { throw new Error('phải báo lỗi'); },
      function (e) { assert.ok(/mật khẩu/.test(e.message), e.message); });
  }).then(function () {
    return load(new Uint8Array(Buffer.from('không phải pdf'))).then(function () { throw new Error('phải báo lỗi'); },
      function (e) { assert.ok(/Không đọc được/.test(e.message), e.message); });
  });
}));

Promise.all(tests).then(function () {
  if (failed) { console.log(failed + ' kiểm thử nối PDF thất bại'); process.exit(1); }
  console.log('Kiểm thử nối PDF đều đạt');
});
