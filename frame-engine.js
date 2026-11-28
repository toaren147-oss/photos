/*
 * TAOREN Frame Engine
 * หาช่องใส่รูปจากไฟล์กรอบ PNG อัตโนมัติ (ส่วนที่โปร่งใส) ได้ทุกรูปทรง:
 * สี่เหลี่ยม วงกลม วงรี หัวใจ สี่เหลี่ยมคางหมู ดาว หรือรูปทรงอิสระ
 * แล้ววางรูปลงในช่องแบบเต็มช่อง (cover) ตัดขอบตามรูปทรงพอดี และวางกรอบทับด้านบน
 *
 * ใช้งาน:
 *   const frame = await FrameEngine.loadImage(fileOrUrl);
 *   const layout = FrameEngine.detectSlots(frame);          // { width, height, slots:[...] }
 *   const canvas = FrameEngine.compose(frame, layout, [img1, img2, ...], adjustments);
 *   const blob = await FrameEngine.toBlob(canvas, 0.92);
 *
 * adjustments[i] = { zoom: 1, fx: 0.5, fy: 0.4 }  (fx/fy = จุดโฟกัสของรูป 0–1, zoom >= 1)
 */
(function (global) {
  'use strict';

  var DEFAULTS = {
    alphaThreshold: 128,   // พิกเซลที่ alpha ต่ำกว่านี้ = ช่องใส่รูป
    minAreaRatio: 0.004,   // ตัดช่องที่เล็กกว่า 0.4% ของภาพทิ้ง (จุดโปร่งใสเล็กๆ ขอบตัวหนังสือ ฯลฯ)
    bleed: 3,              // ขยายรูปเลยขอบช่องออกไปกี่พิกเซล เพื่อไม่ให้เห็นขอบขาวตรงขอบกรอบที่เบลอ
    autoRotate: true,      // หมุนรูปตามความเอียงของช่อง (วัดจากขอบบนและขอบล่างของช่อง)
    separate: 12,          // แยกช่องที่เชื่อมกันด้วยแถบโปร่งใสที่แคบกว่า ~24px ออกจากกัน (0 = ไม่แยก)
    keyColor: null         // ถ้ากรอบไม่มีพื้นโปร่งใส ใส่สีช่องเช่น '#00ff00' เพื่อใช้สีนั้นเป็นช่องแทน
  };

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var url = src, revoke = false;
      if (typeof Blob !== 'undefined' && src instanceof Blob) { url = URL.createObjectURL(src); revoke = true; }
      var img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = function () { if (revoke) URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { if (revoke) URL.revokeObjectURL(url); reject(new Error('โหลดรูปไม่สำเร็จ')); };
      img.src = url;
    });
  }

  function sizeOf(img) {
    return { w: img.naturalWidth || img.videoWidth || img.width, h: img.naturalHeight || img.videoHeight || img.height };
  }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
    return c;
  }

  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
  }

  // ---------- หาช่องใส่รูป ----------
  function detectSlots(frameImg, options) {
    var o = Object.assign({}, DEFAULTS, options || {});
    var s = sizeOf(frameImg), W = s.w, H = s.h, N = W * H;
    var c = makeCanvas(W, H), ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(frameImg, 0, 0);
    var d = ctx.getImageData(0, 0, W, H).data;

    var hole = new Uint8Array(N), count = 0, i;
    var key = hexToRgb(o.keyColor);
    for (i = 0; i < N; i++) {
      var a = d[i * 4 + 3];
      var isHole = a < o.alphaThreshold;
      if (!isHole && key) {
        var dr = d[i * 4] - key[0], dg = d[i * 4 + 1] - key[1], db = d[i * 4 + 2] - key[2];
        isHole = dr * dr + dg * dg + db * db < 60 * 60;
      }
      if (isHole) { hole[i] = 1; count++; }
    }

    // 1) กัดขอบช่องเข้าไป (erode) เพื่อตัดแถบโปร่งใสบางๆ ที่เชื่อมช่องสองช่องเข้าด้วยกัน
    var sep = Math.max(0, o.separate | 0);
    var core = sep ? erode(hole, W, H, sep) : hole;

    // 2) ติดป้ายแต่ละช่องจากแกนที่กัดแล้ว
    var labels = new Int32Array(N), queue = new Int32Array(N), qh = 0, qt = 0, next = 0, p, x, y;
    for (var start = 0; start < N; start++) {
      if (!core[start] || labels[start]) continue;
      next++;
      var sp = qt; labels[start] = next; queue[qt++] = start;
      while (sp < qt) {
        p = queue[sp++]; x = p % W;
        if (x > 0 && core[p - 1] && !labels[p - 1]) { labels[p - 1] = next; queue[qt++] = p - 1; }
        if (x < W - 1 && core[p + 1] && !labels[p + 1]) { labels[p + 1] = next; queue[qt++] = p + 1; }
        if (p >= W && core[p - W] && !labels[p - W]) { labels[p - W] = next; queue[qt++] = p - W; }
        if (p < N - W && core[p + W] && !labels[p + W]) { labels[p + W] = next; queue[qt++] = p + W; }
      }
    }
    // 3) ขยายแต่ละช่องกลับออกไปจนเต็มพื้นที่โปร่งใสเดิม (ช่องที่ชนกันจะแบ่งกันตรงกลางแถบเชื่อม)
    while (qh < qt) {
      p = queue[qh++]; x = p % W; var l = labels[p];
      if (x > 0 && hole[p - 1] && !labels[p - 1]) { labels[p - 1] = l; queue[qt++] = p - 1; }
      if (x < W - 1 && hole[p + 1] && !labels[p + 1]) { labels[p + 1] = l; queue[qt++] = p + 1; }
      if (p >= W && hole[p - W] && !labels[p - W]) { labels[p - W] = l; queue[qt++] = p - W; }
      if (p < N - W && hole[p + W] && !labels[p + W]) { labels[p + W] = l; queue[qt++] = p + W; }
    }
    // 4) สรุปขนาดของแต่ละช่อง
    var stat = [];
    for (p = 0; p < N; p++) {
      var lb = labels[p]; if (!lb) continue;
      x = p % W; y = (p - x) / W;
      var st = stat[lb] || (stat[lb] = { label: lb, area: 0, minX: W, minY: H, maxX: 0, maxY: 0 });
      st.area++;
      if (x < st.minX) st.minX = x; if (x > st.maxX) st.maxX = x;
      if (y < st.minY) st.minY = y; if (y > st.maxY) st.maxY = y;
    }
    var comps = [], minArea = Math.max(50, N * o.minAreaRatio);
    stat.forEach(function (st) {
      if (st && st.area >= minArea) comps.push({ label: st.label, area: st.area, x: st.minX, y: st.minY, w: st.maxX - st.minX + 1, h: st.maxY - st.minY + 1 });
    });

    var slots = comps.map(function (k) {
      var info = analyse(labels, W, k);
      var angle = o.autoRotate ? tilt(labels, W, k) : 0;
      var ext = extents(labels, W, k, angle);
      if (angle && k.area / (ext.w * ext.h) > 0.95) info = { shape: 'rect', name: 'สี่เหลี่ยม' };
      return {
        x: k.x, y: k.y, w: k.w, h: k.h, area: k.area,
        fill: k.area / (k.w * k.h),
        shape: info.shape, shapeName: angle ? info.name + ' เอียง ' + (angle * 180 / Math.PI).toFixed(1) + '°' : info.name,
        angle: angle, ew: ext.w, eh: ext.h, cx: ext.cx, cy: ext.cy,
        mask: buildMask(labels, W, k, o.bleed), bleed: o.bleed
      };
    });

    // เรียงช่อง: บนลงล่าง ถ้าอยู่แถวเดียวกันเรียงซ้ายไปขวา
    slots.sort(function (a, b) { return (a.y + a.h / 2) - (b.y + b.h / 2); });
    var rows = [];
    slots.forEach(function (sl) {
      var row = rows.find(function (r) {
        var top = Math.max(r.y1, sl.y), bot = Math.min(r.y2, sl.y + sl.h);
        return bot - top > 0.5 * Math.min(r.y2 - r.y1, sl.h);
      });
      if (row) { row.items.push(sl); row.y1 = Math.min(row.y1, sl.y); row.y2 = Math.max(row.y2, sl.y + sl.h); }
      else rows.push({ y1: sl.y, y2: sl.y + sl.h, items: [sl] });
    });
    var ordered = [];
    rows.forEach(function (r) { r.items.sort(function (a, b) { return a.x - b.x; }); ordered = ordered.concat(r.items); });
    ordered.forEach(function (sl, idx) { sl.index = idx; });

    return { width: W, height: H, slots: ordered, labels: labels, transparentPixels: count };
  }

  // วัดความเอียงของช่อง: ขอบบนและขอบล่างต้องเป็นเส้นตรงและเอียงเท่ากัน จึงจะหมุนรูปตาม
  function tilt(labels, W, k) {
    var x0 = k.x + Math.floor(k.w * 0.1), x1 = k.x + Math.ceil(k.w * 0.9);
    var tops = [], bots = [];
    for (var x = x0; x < x1; x++) {
      var t = -1, b = -1;
      for (var y = k.y; y < k.y + k.h; y++) if (labels[y * W + x] === k.label) { t = y; break; }
      for (y = k.y + k.h - 1; y >= k.y; y--) if (labels[y * W + x] === k.label) { b = y; break; }
      if (t >= 0) { tops.push([x, t]); bots.push([x, b]); }
    }
    var ft = fit(tops), fb = fit(bots);
    if (!ft || !fb || ft.r2 < 0.98 || fb.r2 < 0.98) return 0;
    var at = Math.atan(ft.slope), ab = Math.atan(fb.slope);
    if (Math.abs(at - ab) > 3 * Math.PI / 180) return 0;
    var a = (at + ab) / 2;
    if (Math.abs(a) < 0.4 * Math.PI / 180 || Math.abs(a) > 25 * Math.PI / 180) return 0;
    return a;
  }
  function fit(pts) {
    var n = pts.length; if (n < 10) return null;
    var mx = 0, my = 0, i;
    for (i = 0; i < n; i++) { mx += pts[i][0]; my += pts[i][1]; }
    mx /= n; my /= n;
    var sxy = 0, sxx = 0, syy = 0;
    for (i = 0; i < n; i++) { var a = pts[i][0] - mx, b = pts[i][1] - my; sxy += a * b; sxx += a * a; syy += b * b; }
    var slope = sxy / sxx;
    return { slope: slope, r2: syy === 0 ? 1 : (sxy * sxy) / (sxx * syy) };
  }
  // ขนาดของช่องเมื่อมองตามแนวเอียง (ใช้คำนวณให้รูปเต็มช่องพอดีหลังหมุน)
  function extents(labels, W, k, angle) {
    if (!angle) return { w: k.w, h: k.h, cx: k.x + k.w / 2, cy: k.y + k.h / 2 };
    var c = Math.cos(angle), s = Math.sin(angle), minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (var y = k.y; y < k.y + k.h; y++) {
      for (var x = k.x; x < k.x + k.w; x++) {
        if (labels[y * W + x] !== k.label) continue;
        var u = x * c + y * s, v = -x * s + y * c;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
    }
    var cu = (minU + maxU) / 2, cv = (minV + maxV) / 2;
    return { w: maxU - minU + 1, h: maxV - minV + 1, cx: cu * c - cv * s, cy: cu * s + cv * c };
  }

  // กัดขอบพื้นที่โปร่งใสด้วยหน้าต่างสี่เหลี่ยมขนาด (2r+1) ใช้ prefix sum จึงเร็วแม้ภาพใหญ่
  function erode(src, W, H, r) {
    var tmp = new Uint8Array(W * H), out = new Uint8Array(W * H), pre = new Int32Array(Math.max(W, H) + 1), x, y, a, b;
    for (y = 0; y < H; y++) {
      var row = y * W; pre[0] = 0;
      for (x = 0; x < W; x++) pre[x + 1] = pre[x] + src[row + x];
      for (x = 0; x < W; x++) {
        if (!src[row + x]) continue;
        a = Math.max(0, x - r); b = Math.min(W - 1, x + r);
        if (pre[b + 1] - pre[a] === b - a + 1) tmp[row + x] = 1;
      }
    }
    for (x = 0; x < W; x++) {
      pre[0] = 0;
      for (y = 0; y < H; y++) pre[y + 1] = pre[y] + tmp[y * W + x];
      for (y = 0; y < H; y++) {
        if (!tmp[y * W + x]) continue;
        a = Math.max(0, y - r); b = Math.min(H - 1, y + r);
        if (pre[b + 1] - pre[a] === b - a + 1) out[y * W + x] = 1;
      }
    }
    return out;
  }

  // วิเคราะห์รูปทรง (ใช้แสดงผลเท่านั้น การวางรูปใช้ mask จริงทุกพิกเซล จึงรองรับทุกรูปทรง)
  function analyse(labels, W, k) {
    var fill = k.area / (k.w * k.h);
    if (fill > 0.96) return { shape: 'rect', name: 'สี่เหลี่ยม' };

    var cx = k.x + k.w / 2, cy = k.y + k.h / 2, rx = k.w / 2, ry = k.h / 2;
    var inEll = 0, ellArea = 0, x, y;
    var rowsRuns = [], rowWidths = [];
    for (y = k.y; y < k.y + k.h; y++) {
      var runs = 0, inside = false, left = -1, right = -1;
      for (x = k.x; x < k.x + k.w; x++) {
        var on = labels[y * W + x] === k.label;
        var dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry, e = dx * dx + dy * dy <= 1;
        if (e) { ellArea++; if (on) inEll++; }
        if (on && !inside) { runs++; if (left < 0) left = x; }
        if (on) right = x;
        inside = on;
      }
      rowsRuns.push(runs);
      rowWidths.push(right >= 0 ? { l: left, r: right } : null);
    }
    var ellCover = inEll / ellArea, ellPrecision = inEll / k.area;
    if (ellCover > 0.97 && ellPrecision > 0.97) {
      return Math.abs(k.w - k.h) / Math.max(k.w, k.h) < 0.05 ? { shape: 'circle', name: 'วงกลม' } : { shape: 'ellipse', name: 'วงรี' };
    }

    // หัวใจ: ส่วนบนมี 2 โค้ง (บางแถวมี 2 ช่วง) และด้านล่างแหลม
    var topRows = Math.floor(k.h * 0.3), twoLobes = 0;
    for (y = 0; y < topRows; y++) if (rowsRuns[y] >= 2) twoLobes++;
    var bottom = rowWidths[Math.floor(k.h * 0.92)];
    var mid = rowWidths[Math.floor(k.h * 0.4)];
    if (twoLobes > topRows * 0.15 && bottom && mid && (bottom.r - bottom.l) < (mid.r - mid.l) * 0.35) {
      return { shape: 'heart', name: 'หัวใจ' };
    }

    // คางหมู: ทุกแถวเป็นช่วงเดียว และขอบซ้าย/ขวาเป็นเส้นตรง
    var single = rowsRuns.every(function (r) { return r <= 1; });
    if (single && lineFit(rowWidths, 'l') > 0.995 && lineFit(rowWidths, 'r') > 0.995) {
      var t = rowWidths[0], b = rowWidths[rowWidths.length - 1];
      if (t && b && Math.abs((t.r - t.l) - (b.r - b.l)) > k.w * 0.08) return { shape: 'trapezoid', name: 'สี่เหลี่ยมคางหมู' };
      return { shape: 'polygon', name: 'สี่เหลี่ยมด้านขนาน' };
    }
    if (fill > 0.88) return { shape: 'quad', name: 'สี่เหลี่ยม' };
    return { shape: 'custom', name: 'รูปทรงอิสระ' };
  }

  function lineFit(rows, key) {
    var xs = [], ys = [];
    rows.forEach(function (r, i) { if (r) { xs.push(i); ys.push(r[key]); } });
    var n = xs.length; if (n < 3) return 0;
    var mx = 0, my = 0, i;
    for (i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    var sxy = 0, sxx = 0, syy = 0;
    for (i = 0; i < n; i++) { var a = xs[i] - mx, b = ys[i] - my; sxy += a * b; sxx += a * a; syy += b * b; }
    if (syy === 0) return 1;
    return (sxy * sxy) / (sxx * syy);
  }

  function buildMask(labels, W, k, bleed) {
    var base = makeCanvas(k.w, k.h), bctx = base.getContext('2d');
    var img = bctx.createImageData(k.w, k.h), md = img.data;
    for (var y = 0; y < k.h; y++) {
      var row = (k.y + y) * W + k.x;
      for (var x = 0; x < k.w; x++) if (labels[row + x] === k.label) md[(y * k.w + x) * 4 + 3] = 255;
    }
    bctx.putImageData(img, 0, 0);
    var m = makeCanvas(k.w + bleed * 2, k.h + bleed * 2), mctx = m.getContext('2d');
    for (var dy = -bleed; dy <= bleed; dy++)
      for (var dx = -bleed; dx <= bleed; dx++)
        if (dx * dx + dy * dy <= bleed * bleed) mctx.drawImage(base, bleed + dx, bleed + dy);
    return m;
  }

  // ---------- วางรูปลงกรอบ ----------
  // ตำแหน่งรูปในแนวของช่อง (หลังหมุน): x,y เทียบกับจุดกลางช่อง
  function placement(slot, photo, adj) {
    var ps = sizeOf(photo), a = Object.assign({ zoom: 1, fx: 0.5, fy: 0.4 }, adj || {});
    var ew = slot.ew || slot.w, eh = slot.eh || slot.h;
    var scale = Math.max(ew / ps.w, eh / ps.h) * Math.max(1, a.zoom);
    var dw = ps.w * scale, dh = ps.h * scale;
    return { x: -ew / 2 + (ew - dw) * clamp01(a.fx), y: -eh / 2 + (eh - dh) * clamp01(a.fy), w: dw, h: dh, ew: ew, eh: eh };
  }

  function compose(frameImg, layout, photos, adjustments, options) {
    var o = Object.assign({ background: '#ffffff' }, options || {});
    var out = makeCanvas(layout.width, layout.height), ctx = out.getContext('2d');
    if (o.background) { ctx.fillStyle = o.background; ctx.fillRect(0, 0, out.width, out.height); }
    layout.slots.forEach(function (slot, i) {
      var photo = photos && photos[i];
      if (!photo) return;
      var b = slot.bleed, tmp = makeCanvas(slot.mask.width, slot.mask.height), t = tmp.getContext('2d');
      var p = placement(slot, photo, adjustments && adjustments[i]);
      t.imageSmoothingQuality = 'high';
      var cx = slot.cx != null ? slot.cx : slot.x + slot.w / 2, cy = slot.cy != null ? slot.cy : slot.y + slot.h / 2;
      t.save();
      t.translate(cx - (slot.x - b), cy - (slot.y - b));
      if (slot.angle) t.rotate(slot.angle);
      t.drawImage(photo, p.x, p.y, p.w, p.h);
      t.restore();
      t.globalCompositeOperation = 'destination-in';
      t.drawImage(slot.mask, 0, 0);
      ctx.drawImage(tmp, slot.x - b, slot.y - b);
    });
    ctx.drawImage(frameImg, 0, 0, layout.width, layout.height);
    return out;
  }

  // หาว่าจุด (x,y) บนกรอบอยู่ในช่องไหน (ใช้กับการคลิก/ลากปรับรูป)
  function slotAt(layout, x, y) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return -1;
    for (var i = 0; i < layout.slots.length; i++) {
      var s = layout.slots[i];
      if (x < s.x || y < s.y || x >= s.x + s.w || y >= s.y + s.h) continue;
      var mx = x - s.x + s.bleed, my = y - s.y + s.bleed;
      var a = s.mask.getContext('2d').getImageData(mx, my, 1, 1).data[3];
      if (a > 0) return i;
    }
    return -1;
  }

  function toBlob(canvas, quality) {
    return new Promise(function (r) { canvas.toBlob(r, 'image/jpeg', quality || 0.92); });
  }

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  global.FrameEngine = { loadImage: loadImage, detectSlots: detectSlots, compose: compose, placement: placement, slotAt: slotAt, toBlob: toBlob, DEFAULTS: DEFAULTS };
})(typeof window !== 'undefined' ? window : this);
