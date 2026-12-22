// Модуль inti: данные JSON + необязательная подложка -> SVG
const INTI_PAL = ['#0275cc', '#db0000', '#54ba00', '#fabc41', '#ff00f7', '#00b7b7', '#8a4fff', '#ff7a00'];
let intiSectors = [];
let intiSeats = [];
let intiTop = [];     // остальные элементы данных после секторов и мест (в них может быть геометрия секторов)
let intiSub = null;
let intiExtra = [];   // дополнительные слои подложки (если страница грузит несколько SVG)

function initInti() {
    setupDropzone('inti-dropzone', 'inti-file', readIntiFile);
    document.getElementById('inti-subtxt').addEventListener('input', () => loadIntiSub(document.getElementById('inti-subtxt').value));
    document.getElementById('inti-src').addEventListener('input', () => { parseInti(true); });
    document.querySelectorAll('#panel-inti [data-copy]').forEach(b => {
        b.addEventListener('click', () => {
            navigator.clipboard.writeText(document.getElementById(b.dataset.copy).textContent).then(() => {
                const t = b.textContent;
                b.textContent = 'Скопировано';
                setTimeout(() => { b.textContent = t; }, 1200);
            });
        });
    });
}

async function readIntiFile(file) {
    const t = await file.text();
    document.getElementById('inti-subtxt').value = t;
    loadIntiSub(t);
}

function loadIntiSub(t) {
    const info = document.getElementById('inti-subinfo');
    if (!t.trim()) { intiSub = null; info.textContent = ''; return; }
    const m = t.match(/<svg[^>]*>/i);
    const vb = m && m[0].match(/viewBox\s*=\s*"([^"]*)"/i);
    const box = vb ? parseViewBox(vb[1]) : null;
    if (!m || !box) { intiSub = null; info.textContent = 'Не найден <svg> или viewBox'; return; }
    intiSub = { vb: box, inner: t.slice(t.indexOf(m[0]) + m[0].length, t.lastIndexOf('</svg>')) };
    info.textContent = '✓ подложка загружена, viewBox: ' + box.join(' ');
    info.style.color = '#3fb950';
}

// Проверка и разбор данных; quiet = без сообщений об ошибке (при вводе)
function parseInti(quiet) {
    let d;
    try { d = JSON.parse(document.getElementById('inti-src').value); }
    catch (e) { if (!quiet) throw new Error('Ошибка JSON'); return false; }
    const bad = () => { if (!quiet) throw new Error('Это не данные мест. Нужен массив [[сектора],[места]], где место = [id,"ряд","место",x,y,сектор]'); return false; };
    if (!Array.isArray(d) || !Array.isArray(d[0]) || !Array.isArray(d[1])) return bad();
    const t = d[1][0], q = d[0][0];
    if (!(Array.isArray(t) && t.length === 6 && typeof t[1] === 'string' && typeof t[3] === 'number' &&
          typeof t[4] === 'number' && Array.isArray(q) && typeof q[1] === 'string' && d[1].length > 20)) return bad();
    intiSectors = d[0];
    intiSeats = d[1];
    intiTop = d.slice(2);
    const sel = document.getElementById('inti-sec');
    const cur = sel.value;
    sel.innerHTML = '<option value="">все</option>' + intiSectors.map(s => `<option value="${esc(s[0])}">${esc(s[1])}</option>`).join('');
    sel.value = cur;
    return true;
}

// Краткая запись данных для диагностики: длинные строки и массивы сокращаются, видна только форма
function intiBrief(v, d) {
    d = d || 0;
    if (typeof v === 'string') return JSON.stringify(v.length > 40 ? v.slice(0, 40) + '…[' + v.length + ']' : v);
    if (Array.isArray(v)) {
        if (d > 5) return '[…]';
        return '[' + v.slice(0, 8).map(x => intiBrief(x, d + 1)).join(',') + (v.length > 8 ? ',…(' + v.length + ')' : '') + ']';
    }
    if (v && typeof v === 'object') {
        if (d > 5) return '{…}';
        return '{' + Object.keys(v).slice(0, 12).map(k => JSON.stringify(k) + ':' + intiBrief(v[k], d + 1)).join(',') + '}';
    }
    return JSON.stringify(v);
}

// Контур сектора из данных (сайт рисует голубую рамку сектора по ним, в подложке её нет).
// Ищем геометрию в записи сектора (поля после id и названия) и в записях других массивов данных, привязанных к id сектора.
// Понимаем: path "M…", строку точек, <path>/<polygon> текстом, массив пар [x,y], плоский массив чисел,
// прямоугольник [x,y,w,h] или [x1,y1,x2,y2], объект {x,y,width,height} или с полем d/points/path/polygon/outline/contour/shape/rect.
// Чтобы не принять за контур цены или цвета, геометрия должна лежать рядом с местами этого сектора.
// Возвращает строку d для <path> или null.
function intiSectorOutline(rec, seats) {
    if (!Array.isArray(rec)) return null;
    const num = v => typeof v === 'number' && isFinite(v);
    const ring = pairs => 'M' + pairs.map(p => p[0] + ' ' + p[1]).join(' L') + ' Z';
    const fromNumbers = a => { const r = []; for (let i = 0; i + 1 < a.length; i += 2) r.push([a[i], a[i + 1]]); return r; };
    const rectPts = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    const KEYS = /^(d|path|points|polygon|polyline|outline|contour|shape|border|coords?|rect|bounds?|area|zone)$/i;
    const shape = pts => ({ d: ring(pts), pts });

    // Разбор значения: список вариантов { d, pts } (у прямоугольника из 4 чисел их два)
    function parse(v, depth) {
        if (depth > 3 || v == null) return [];
        if (typeof v === 'string') {
            const t = v.trim();
            if (t.length < 12) return [];
            let m = t.match(/<path[^>]*\sd\s*=\s*["']([^"']+)["']/i);
            if (m) return parse(m[1], depth + 1);
            m = t.match(/<poly(?:gon|line)[^>]*\spoints\s*=\s*["']([^"']+)["']/i);
            if (m) return parse(m[1], depth + 1);
            if (/^[Mm]\s*-?[\d.]/.test(t) && /^[MmLlHhVvCcSsQqTtAaZz\d\s.,eE+-]+$/.test(t)) {
                const n = (t.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi) || []).map(Number);
                return [{ d: t, strong: true, pts: /[a-z]/.test(t.replace(/[eE]/g, '')) ? null : fromNumbers(n) }];   // относительные команды: положение не проверяем
            }
            if (/^[-\d.,\s eE+]+$/.test(t)) {
                const n = (t.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi) || []).map(Number);
                if (n.length >= 6 && n.length % 2 === 0) return [shape(fromNumbers(n))];
            }
            return [];
        }
        if (Array.isArray(v)) {
            if (v.length === 4 && v.every(num)) {
                const out = [];
                if (v[2] > 0 && v[3] > 0) out.push({ area: v[2] * v[3], r: shape(rectPts(v[0], v[1], v[2], v[3])) });   // [x, y, ширина, высота]
                if (v[2] > v[0] && v[3] > v[1]) out.push({ area: (v[2] - v[0]) * (v[3] - v[1]), r: shape(rectPts(v[0], v[1], v[2] - v[0], v[3] - v[1])) });   // [x1, y1, x2, y2]
                // варианты взаимоисключающие: берём подходящий с меньшей площадью (запись [x, y, w, h] или [x1, y1, x2, y2] читается неоднозначно)
                const res = out.sort((a, b) => a.area - b.area).map(o => o.r);
                res.exclusive = true;
                return res;
            }
            if (v.length >= 6 && v.length % 2 === 0 && v.every(num)) return [shape(fromNumbers(v))];
            if (v.length >= 3 && v.every(p => Array.isArray(p) && p.length >= 2 && num(p[0]) && num(p[1]))) return [shape(v.map(p => [p[0], p[1]]))];
            // массив объектов с геометрией: [{path: "M…", center: {…}, tooltip: …}] (так сайт Intickets хранит контур сектора)
            if (v.length && v.every(r => r && typeof r === 'object' && !Array.isArray(r))) {
                const parts = v.map(r => parse(r, depth + 1)[0]).filter(Boolean);
                if (parts.length) return [{ d: parts.map(x => x.d).join(' '), strong: parts.every(x => x.strong), pts: [].concat(...parts.map(x => x.pts || [])) }];
                return [];
            }
            // несколько контуров: массив массивов точек
            if (v.length && v.every(r => Array.isArray(r))) {
                const parts = v.map(r => parse(r, depth + 1)[0]).filter(Boolean);
                if (parts.length === v.length) return [{ d: parts.map(x => x.d).join(' '), pts: [].concat(...parts.map(x => x.pts || [])) }];
            }
            return [];
        }
        if (typeof v === 'object') {
            const pick = (...ks) => { for (const k of ks) { const x = v[k]; if (num(x)) return x; } return null; };
            const x = pick('x', 'left', 'x1'), y = pick('y', 'top', 'y1');
            const w = pick('w', 'width'), h = pick('h', 'height');
            if (x !== null && y !== null && w > 0 && h > 0) return [shape(rectPts(x, y, w, h))];
            const x2 = pick('right', 'x2'), y2 = pick('bottom', 'y2');
            if (x !== null && y !== null && x2 > x && y2 > y) return [shape(rectPts(x, y, x2 - x, y2 - y))];
            for (const k of Object.keys(v)) { if (KEYS.test(k)) { const r = parse(v[k], depth + 1); if (r.length) return r; } }
        }
        return [];
    }

    // Рамка мест сектора, чуть расширенная (если мест нет, сверять не с чем)
    let padX = 20, padY = 20, x0 = 0, y0 = 0;
    if (seats.length) {
        const xs = seats.map(s => s[3]), ys = seats.map(s => s[4]);
        x0 = Math.min(...xs); y0 = Math.min(...ys);
        padX = Math.max(20, (Math.max(...xs) - x0) * 0.25); padY = Math.max(20, (Math.max(...ys) - y0) * 0.25);
    }
    let best = null;
    for (let i = 2; i < rec.length; i++) {
        const variants = parse(rec[i], 0);
        for (const r of variants) {
            // Надёжная геометрия (path из объекта или строка пути) берётся как есть: у танцпола и зон без мест сверять не с чем.
            // Всё остальное (числа, точки) должно лежать рядом с местами сектора: не меньше половины мест в рамке геометрии
            if (!r.strong) {
                if (!seats.length) continue;
                if (r.pts && r.pts.length) {
                    const px = r.pts.map(p => p[0]), py = r.pts.map(p => p[1]);
                    const a0 = Math.min(...px), a1 = Math.max(...px), b0 = Math.min(...py), b1 = Math.max(...py);
                    const inBox = seats.filter(s => s[3] >= a0 - padX && s[3] <= a1 + padX && s[4] >= b0 - padY && s[4] <= b1 + padY).length;
                    if (inBox < seats.length * 0.5) continue;
                }
            }
            if (!best || r.d.length > best.d.length) best = r;
            if (variants.exclusive) break;
        }
    }
    return best ? best.d : null;
}

// Записи из дополнительных массивов данных (всё после секторов и мест), привязанные к id сектора:
// запись [id, …] или значение объекта, где ключ - id сектора. Возвращает Map id -> список значений
function intiSectorExtras(top, sectors) {
    const ids = new Set(sectors.map(s => String(s[0])));
    const out = new Map();
    const add = (id, vals) => { if (!out.has(id)) out.set(id, []); out.get(id).push(...vals); };
    top.forEach(part => {
        if (Array.isArray(part)) {
            part.forEach(rec => {
                if (!Array.isArray(rec) || rec.length < 2) return;
                const id = [rec[0], rec[1]].map(String).find(x => ids.has(x));
                if (id !== undefined) add(id, rec.slice(1));
            });
        } else if (part && typeof part === 'object') {
            Object.keys(part).forEach(k => { if (ids.has(k)) add(k, [part[k]]); });
        }
    });
    return out;
}

// Выбор контуров по геометрии (без DOM, поэтому легко проверяется).
// cands: [{b:{x,y,width,height}, round, inside:[индексы мест внутри]}], pts: [{x,y,sec}]
// Возвращает [{cand, sec, kind}], kind = 'around' | 'inside'.
// Проход 1 ("вокруг"): контур стола, внутри которого мест нет, а места стоят вокруг него со всех сторон.
//   Каждое место закрепляется за ближайшим таким контуром, поэтому диваны, охватывающие места, контурами не считаются.
// Проход 2 ("внутри"): прежнее правило - самый внутренний контур, внутри которого места одного сектора,
//   но только если его места ещё не закреплены за столом из прохода 1.
function intiPickOutlines(cands, pts) {
    const moved = [];
    if (!cands.length || !pts.length) return moved;

    // Типичное расстояние до соседнего места (по выборке, чтобы не считать все пары)
    const step = Math.max(1, Math.floor(pts.length / 300));
    const nns = [];
    for (let i = 0; i < pts.length; i += step) {
        let best = Infinity;
        for (let j = 0; j < pts.length; j++) {
            if (j === i) continue;
            const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
            if (d > 0 && d < best) best = d;
        }
        if (isFinite(best)) nns.push(best);
    }
    nns.sort((a, b) => a - b);
    const nn = nns.length ? nns[Math.floor(nns.length / 2)] : 30;
    const gap = Math.max(10, nn);   // насколько далеко от контура стола могут стоять его места

    const claimed = new Uint8Array(pts.length);
    const dist = (c, p) => {
        const b = c.b;
        if (c.round) return Math.max(0, Math.hypot(p.x - (b.x + b.width / 2), p.y - (b.y + b.height / 2)) - (b.width + b.height) / 4);
        const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.width)), dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.height));
        return Math.hypot(dx, dy);
    };

    // Проход 1
    const ring = cands.filter(c => !c.inside.length &&
        Math.max(c.b.width, c.b.height) <= 5 * Math.min(c.b.width, c.b.height));
    const best = new Array(pts.length).fill(null);   // для каждого места: [расстояние, контур]
    ring.forEach((c, ci) => {
        pts.forEach((p, k) => {
            if (p.x < c.b.x - gap || p.x > c.b.x + c.b.width + gap || p.y < c.b.y - gap || p.y > c.b.y + c.b.height + gap) return;
            const d = dist(c, p);
            if (d <= gap && (!best[k] || d < best[k][0])) best[k] = [d, ci];
        });
    });
    const owned = ring.map(() => []);
    best.forEach((v, k) => { if (v) owned[v[1]].push(k); });
    ring.forEach((c, ci) => {
        const ks = owned[ci];
        if (ks.length < 2) return;
        // места должны стоять вокруг контура, а не с одной стороны (скамья, сцена): наибольший пропуск по углу < 250 градусов
        const cx = c.b.x + c.b.width / 2, cy = c.b.y + c.b.height / 2;
        const ang = ks.map(k => Math.atan2(pts[k].y - cy, pts[k].x - cx)).sort((a, b) => a - b);
        let maxGap = 2 * Math.PI - (ang[ang.length - 1] - ang[0]);
        for (let i = 1; i < ang.length; i++) maxGap = Math.max(maxGap, ang[i] - ang[i - 1]);
        if (maxGap > 250 * Math.PI / 180) return;
        // сектор: преобладающий среди закреплённых мест
        const cnt = new Map();
        ks.forEach(k => cnt.set(pts[k].sec, (cnt.get(pts[k].sec) || 0) + 1));
        const top = Array.from(cnt.entries()).sort((a, b) => b[1] - a[1])[0];
        if (top[1] / ks.length < 0.6) return;
        ks.forEach(k => { claimed[k] = 1; });
        c.used = true;
        moved.push({ cand: c, sec: top[0], kind: 'around' });
    });

    // Проход 2
    const free = cands.filter(c => !c.used && c.inside.length && c.inside.every(k => !claimed[k]));
    const inner2 = (a, b) => b.b.x >= a.b.x - 0.5 && b.b.y >= a.b.y - 0.5 && b.b.x + b.b.width <= a.b.x + a.b.width + 0.5 && b.b.y + b.b.height <= a.b.y + a.b.height + 0.5;
    free.forEach(a => {
        // не самый внутренний: внутри него есть другой контур с местами
        const hasInner = free.some(b => b !== a && b.b.width * b.b.height < a.b.width * a.b.height && inner2(a, b));
        if (hasInner) return;
        const secs = new Set(a.inside.map(k => pts[k].sec));
        if (secs.size !== 1) return;   // места разных секторов: контур остаётся в подложке
        moved.push({ cand: a, sec: Array.from(secs)[0], kind: 'inside' });
    });
    return moved;
}

// Запасной вариант (когда в данных секторов нет контуров): контуры столов из подложки. Связь с местами геометрическая: контур, внутри которого лежат места одного сектора,
// переносится из подложки в группу этого сектора и получает имя Контур_1.
// Берутся только самые внутренние контуры (панели и фоны с несколькими столами остаются в подложке).
function intiExtractOutlines(inner, vb, list) {
    const result = { inner: inner, bySector: new Map(), count: 0 };
    if (!vb || !list.length) return result;
    let doc;
    try {
        doc = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' + inner + '</svg>', 'image/svg+xml');
        if (doc.querySelector('parsererror')) return result;
    } catch (e) { return result; }

    const SEL = 'circle,ellipse,rect,path,polygon';
    const host = hiddenHost();
    const live = document.importNode(doc.documentElement, true);
    host.appendChild(live);
    try {
        const sx = vb[0], sy = vb[1], W = vb[2], H = vb[3];
        const pts = list.map(s => ({ x: s[3] + sx, y: s[4] + sy, sec: String(s[5]) }));
        const liveEls = Array.from(live.querySelectorAll(SEL));
        const origEls = Array.from(doc.querySelectorAll(SEL));
        const cands = [];
        liveEls.forEach((el, i) => {
            for (let p = el.parentNode; p && p.nodeType === 1; p = p.parentNode) {
                if (/^(defs|clipPath|mask|symbol|pattern)$/i.test(p.tagName)) return;
            }
            let bb = null;
            try { bb = el.getBBox(); } catch (e) { return; }
            if (!bb || !(bb.width >= 8) || !(bb.height >= 8)) return;
            const abs = svgAccumulatedMatrix(el);
            const b = ocrBoxByMatrixSafe(bb, abs);
            if (b.width > W * 0.6 || b.height > H * 0.6) return;   // фон и большие панели
            let cs = null;
            try { cs = window.getComputedStyle(el); } catch (e) { cs = null; }
            const stroke = cs ? cs.stroke : '', fill = cs ? cs.fill : '';
            if (!((stroke && stroke !== 'none') || fill === 'none')) return;   // контур: есть обводка или нет заливки
            cands.push({ i, b, round: /^(circle|ellipse)$/i.test(el.tagName), abs, inside: [] });
        });
        // Сетка мест: для каждого контура проверяем только ближайшие ячейки (быстро и на больших объёмах)
        const CELL = Math.max(20, Math.min(W, H) / 40);
        const grid = new Map();
        pts.forEach((p, k) => {
            const key = Math.floor(p.x / CELL) + ',' + Math.floor(p.y / CELL);
            if (!grid.has(key)) grid.set(key, []);
            grid.get(key).push(k);
        });
        // Какие места лежат внутри каждого контура
        cands.forEach(c => {
            const cx = c.b.x + c.b.width / 2, cy = c.b.y + c.b.height / 2, rx = c.b.width / 2, ry = c.b.height / 2;
            for (let gx = Math.floor(c.b.x / CELL); gx <= Math.floor((c.b.x + c.b.width) / CELL); gx++) {
                for (let gy = Math.floor(c.b.y / CELL); gy <= Math.floor((c.b.y + c.b.height) / CELL); gy++) {
                    const cell = grid.get(gx + ',' + gy);
                    if (!cell) continue;
                    cell.forEach(k => {
                        const p = pts[k];
                        if (p.x < c.b.x || p.x > c.b.x + c.b.width || p.y < c.b.y || p.y > c.b.y + c.b.height) return;
                        if (c.round && Math.pow((p.x - cx) / rx, 2) + Math.pow((p.y - cy) / ry, 2) > 1) return;
                        c.inside.push(k);
                    });
                }
            }
        });
        const moved = intiPickOutlines(cands, pts);
        result.stats = { cands: cands.length, around: moved.filter(m => m.kind === 'around').length, inside: moved.filter(m => m.kind === 'inside').length };
        moved.forEach(m => {
            const orig = origEls[m.cand.i];
            if (!orig || !orig.parentNode) return;
            const clone = orig.cloneNode(true);
            const mtx = svgMul([1, 0, 0, 1, -sx, -sy], m.cand.abs);   // в координаты холста
            clone.setAttribute('transform', 'matrix(' + mtx.map(v => Math.round(v * 1e6) / 1e6).join(' ') + ')');
            clone.setAttribute('id', 'Контур_1');
            const klass = [];
            for (let p = orig.parentNode; p && p.nodeType === 1 && p !== doc.documentElement; p = p.parentNode) {
                const c = p.getAttribute && p.getAttribute('class');
                if (c) klass.unshift(c);
            }
            if (klass.length) clone.setAttribute('class', ((clone.getAttribute('class') || '') + ' ' + klass.join(' ')).trim());
            if (!result.bySector.has(m.sec)) result.bySector.set(m.sec, []);
            result.bySector.get(m.sec).push(new XMLSerializer().serializeToString(clone));
            orig.parentNode.removeChild(orig);
            result.count++;
        });
        result.inner = Array.from(doc.documentElement.childNodes).map(n => new XMLSerializer().serializeToString(n)).join('');
    } finally {
        host.remove();
    }
    return result;
}

// bbox элемента в координатах подложки с учётом накопленной матрицы
function ocrBoxByMatrixSafe(b, m) {
    const pts = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
        .map(p => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]]);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

// Дополнительный слой подложки: приводим к размеру основной
function intiLayer(text, baseBox, number) {
    const m = text.match(/<svg[^>]*>/i);
    const vb = m && m[0].match(/viewBox\s*=\s*"([^"]*)"/i);
    const box = vb ? parseViewBox(vb[1]) : null;
    if (!m || !box) return '';
    const inner = text.slice(text.indexOf(m[0]) + m[0].length, text.lastIndexOf('</svg>'));
    let tr = 'translate(' + (-box[0]) + ' ' + (-box[1]) + ')';
    if (baseBox && box[2] > 0 && box[3] > 0 && (Math.abs(box[2] - baseBox[2]) > 1 || Math.abs(box[3] - baseBox[3]) > 1)) {
        tr = 'scale(' + (baseBox[2] / box[2]) + ' ' + (baseBox[3] / box[3]) + ') ' + tr;
    }
    return '<g id="Подложка ' + number + '" transform="' + tr + '">' + inner + '</g>\n';
}

function processInti() {
    try {
        parseInti(false);
        const secId = document.getElementById('inti-sec').value;
        const fmt = document.getElementById('inti-fmt').value;
        const r = seatR(8);
        const names = {}, idx = {};
        intiSectors.forEach((s, i) => { names[s[0]] = s[1]; idx[s[0]] = i; });
        const list = intiSeats.filter(s => !secId || String(s[5]) === secId);
        if (!list.length) throw new Error('Нет мест');

        const xs = list.map(s => s[3]), ys = list.map(s => s[4]), pad = r + 10;
        let x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad;
        let w = Math.max(...xs) + pad - x0, h = Math.max(...ys) + pad - y0;
        // Контуры секторов могут выходить за рамку мест (танцпол): расширяем холст, если подложки нет
        const pathBox = d => {
            if (/[a-zA-Z]/.test(d.replace(/[MLCZmlcz]/g, '').replace(/[eE]/g, ''))) return null;   // только простые команды
            const n = (d.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi) || []).map(Number);
            const px = n.filter((_, i) => i % 2 === 0), py = n.filter((_, i) => i % 2 === 1);
            return px.length && py.length ? { x0: Math.min(...px), x1: Math.max(...px), y0: Math.min(...py), y1: Math.max(...py) } : null;
        };
        const outBoxes = [];
        if (!intiSub) {
            const exAll = intiSectorExtras(intiTop, intiSectors);
            intiSectors.forEach(rec => {
                const id = String(rec[0]);
                if (secId && id !== secId) return;
                const d = intiSectorOutline(rec.concat(exAll.get(id) || []), list.filter(x => String(x[5]) === id));
                const b = d && pathBox(d);
                if (b) outBoxes.push(b);
            });
            if (outBoxes.length) {
                x0 = Math.min(x0, ...outBoxes.map(b => b.x0 - 10)); y0 = Math.min(y0, ...outBoxes.map(b => b.y0 - 10));
                w = Math.max(x0 + w, ...outBoxes.map(b => b.x1 + 10)) - x0; h = Math.max(y0 + h, ...outBoxes.map(b => b.y1 + 10)) - y0;
            }
        }
        // Подложка рисуется от левого верхнего угла холста, места лежат в координатах холста
        let subShift = '';
        if (intiSub) {
            const [sx, sy, sw, sh] = intiSub.vb;
            x0 = 0; y0 = 0; w = sw; h = sh;
            if (sx || sy) subShift = ' transform="translate(' + (-sx) + ' ' + (-sy) + ')"';
        }

        const useColor = document.getElementById('inti-col').checked;
        const circle = s => {
            const id = fmt.replace(/\{r\}/g, s[1]).replace(/\{s\}/g, s[2]).replace(/\{sec\}/g, names[s[5]]);
            const c = useColor ? INTI_PAL[idx[s[5]] % INTI_PAL.length] : '#0275cc';
            return `<circle id="${esc(id)}" cx="${s[3]}" cy="${s[4]}" r="${r}" fill="${c}"/>`;
        };

        // Контуры секторов из данных сектора (если они там есть)
        const secOutline = new Map();
        const seatless = [];   // сектора без мест (танцпол и т.п.), у которых есть только контур
        const extrasBySector = intiSectorExtras(intiTop, intiSectors);
        intiSectors.forEach(rec => {
            const id = String(rec[0]);
            if (secId && id !== secId) return;
            const own = list.filter(x => String(x[5]) === id);
            const full = rec.concat(extrasBySector.get(id) || []);
            const d = intiSectorOutline(full, own);
            if (!d) return;
            secOutline.set(id, '<path id="Контур_1" d="' + esc(d) + '" fill="none" stroke="#000000" stroke-width="1"/>');
            if (!own.length) seatless.push({ id: id, name: rec[1], d: d });
        });

        // Контуры столов из подложки переносим в группы своих секторов
        // Если контуры секторов есть в данных, столы и диваны остаются в подложке как есть.
        // Поиск контуров по подложке нужен только как запасной вариант, когда в данных контуров нет.
        const outl = (intiSub && !secOutline.size) ? intiExtractOutlines(intiSub.inner, intiSub.vb, list) : { inner: '', bySector: new Map(), count: 0 };

        let body;
        if (document.getElementById('inti-grp').checked) {
            const g = {};
            list.forEach(s => (g[s[5]] = g[s[5]] || []).push(s));
            body = Object.keys(g).map(k => {
                const own = (secOutline.has(String(k)) ? [secOutline.get(String(k))] : []).concat(outl.bySector.get(String(k)) || []);
                return `<g id="${esc(sectorTitle(names[k], 'sector'))}">\n${own.join('\n')}${own.length ? '\n' : ''}${g[k].map(circle).join('\n')}\n</g>`;
            }).join('\n');
            // сектора без мест: группа только с контуром
            seatless.forEach(q => {
                body += `\n<g id="${esc(sectorTitle(q.name, 'sector'))}">\n${secOutline.get(q.id)}\n</g>`;
            });
        } else {
            body = list.map(circle).join('\n');
            const all = Array.from(secOutline.values()).concat(Array.from(outl.bySector.values()).flat());
            if (all.length) body = '<g id="Контуры">\n' + all.join('\n') + '\n</g>\n' + body;
        }
        let back = intiSub ? `<g id="Подложка"${subShift}>${outl.count ? outl.inner : intiSub.inner}</g>\n` : '';
        intiExtra.forEach((t, k) => { back += intiLayer(t, intiSub ? intiSub.vb : null, k + 2); });
        let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${y0} ${w} ${h}">\n${back}<g id="Места">\n${body}\n</g>\n</svg>`;

        // Масштаб под размер места: итоговое место 12 px (как в остальных конвертерах)
        const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
        if (parsed.querySelector('parsererror')) {
            addWarn('Масштаб места 12 px не применён: подложка не читается как SVG');
        } else {
            const seatEls = Array.from(parsed.querySelectorAll('g[id="Места"] circle')).filter(c => c.getAttribute('id') !== 'Контур_1');
            if (seatEls.length) applySeatScale(parsed, seatEls);
            svg = new XMLSerializer().serializeToString(parsed);
        }

        if (!secOutline.size && !outl.count) {
            const longest = intiSectors.slice().sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0];
            const sample = (longest ? JSON.stringify(longest).slice(0, 400) : '-') + (intiTop.length ? ' | доп. данных: ' + intiTop.length + ': ' + JSON.stringify(intiTop).slice(0, 300) : '');
            addWarn('Контуров нет: в записях секторов геометрии не найдено, ' + (intiSub ? 'в подложке подходящих контуров нет (кандидатов: ' + (outl.stats ? outl.stats.cands : 0) + ')' : 'подложка не загружена') +
                '. Запись сектора: ' + sample);
        }
        // Сектора, для которых контур не найден (например, танцпол): показываем форму их записей, чтобы можно было доработать разбор
        const noOutline = intiSectors.filter(rec => (!secId || String(rec[0]) === secId) && !secOutline.has(String(rec[0])));
        if (noOutline.length && secOutline.size) {
            addWarn('Без контура остались сектора (' + noOutline.length + '): ' + noOutline.slice(0, 8).map(rec =>
                JSON.stringify(rec[1]) + ' мест ' + intiSeats.filter(x => String(x[5]) === String(rec[0])).length + ' ' + intiBrief(rec.slice(2))).join(' | ') +
                (intiTop.length ? ' | доп.данные: ' + intiBrief(intiTop) : ''));
        }
        console.info('Inti: контуры секторов из данных:', secOutline.size, '| из подложки:', outl.stats || '-');
        // Видимая сводка под полем подложки: откуда взяты контуры (так сразу видно, какая версия и какой режим сработал)
        const infoEl = document.getElementById('inti-subinfo');
        if (infoEl) {
            const baseTxt = (infoEl.textContent || '').replace(/\s*\|?\s*контуры:.*$/, '');
            infoEl.textContent = baseTxt + (baseTxt ? ' | ' : '') + 'контуры: из данных ' + secOutline.size + ', из подложки ' + outl.count;
            infoEl.style.color = '#3fb950';
        }
        showPreview(svg);
        setStatus('✓ Мест: ' + list.length);
        document.getElementById('inti-download').style.display = 'block';
    } catch (e) {
        handleError(e);
    }
}

function downloadInti() { downloadCurrentResult('inti.svg'); }

function clearInti() {
    ['inti-src', 'inti-subtxt'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('inti-file').value = '';
    document.getElementById('inti-subinfo').textContent = '';
    document.getElementById('inti-sec').innerHTML = '<option value="">все</option>';
    intiSub = null; intiSectors = []; intiSeats = []; intiTop = []; intiExtra = [];
    clearResult();
}


function intiApplyBundle(d) {
    if (!d || typeof d.json !== 'string') { setStatus('Неверный формат данных от помощника', true); return; }
    document.getElementById('inti-src').value = d.json;
    intiExtra = Array.isArray(d.svgs) ? d.svgs.filter(x => typeof x === 'string' && x !== d.svg) : [];
    if (typeof d.svg === 'string' && d.svg) {
        document.getElementById('inti-subtxt').value = d.svg;
        loadIntiSub(d.svg);
    }
    try { parseInti(false); } catch (e) { setStatus('Ошибка: ' + e.message, true); return; }
    processInti();
}



document.addEventListener('DOMContentLoaded', initInti);
