// Модуль ocr: надписи, нарисованные кривыми, превращаются в <text>
let ocrSource = '';        // исходный текст SVG
let ocrGroups = [];        // все группы документа (в порядке querySelectorAll('g'))
let ocrItems = [];         // найденные надписи
let ocrBusy = false;
let ocrMode = 'result';    // режим превью: result | original | overlay
let ocrSkipInfo = { real: 0, outline: 0, big: 0 };
const OCR_MIN_CONF = 70;   // ниже этой уверенности надпись по умолчанию не заменяется
let ocrFocusId = null;     // надпись, выбранная в списке (подсвечивается на превью)
let ocrLiveTimer = null;
let ocrCropDoc = null;     // разобранный документ для картинок надписей (разбираем один раз за запуск)

const OCR_ENGINE_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
const OCR_WHITELIST = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрствуфхцчшщъыьэюя-+=/\\().,!? ';
const OCR_GROUP_NAMES = /^(text|txt|texts|labels?)$/i;
// Настройки текста (раньше были полями на вкладке)
const OCR_FONT = 'Arial, sans-serif';
const OCR_FONT_SIZE = 12;
const OCR_COLOR = '#868686';
const OCR_SENTENCE_CASE = true;   // первая буква заглавная, остальные строчные

function initOcr() {
    setupDropzone('ocr-dropzone', 'ocr-file', readOcrFile);
}

async function readOcrFile(file) {
    ocrSetSvg((await file.text()).replace(/^\uFEFF/, ''), file.name);
    if (ocrSource) ocrStart();
}

function ocrUseLast() {
    if (!window.lastResultSvg) { setStatus('Нет результата конвертера: сначала сконвертируйте схему или загрузите файл', true); return; }
    ocrSetSvg(window.lastResultSvg, 'последний результат');
    if (ocrSource) ocrStart();
}

function ocrParse(text) {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    if (doc.querySelector('parsererror')) throw new Error('Файл не является валидным SVG');
    return doc;
}

// Группы с надписями-контурами ищутся автоматически: сначала по имени (text, txt, ...), затем по составу
function ocrFindGroups(doc) {
    const groups = Array.from(doc.querySelectorAll('g'));
    const isGlyphKid = c => !/^(title|desc|defs|style|metadata|text|tspan)$/i.test(c.tagName);
    // Контур буквы: путь либо подпись-группа (без id, только пути, без текста и кругов)
    const onlyPaths = el => Array.from(el.children).every(k => k.tagName === 'path' || (k.tagName === 'g' && !k.getAttribute('id') && k.children.length > 0 && onlyPaths(k)));
    const looksLikeGlyph = c => c.tagName === 'path' || (c.tagName === 'g' && !c.getAttribute('id') && c.children.length > 0 && onlyPaths(c));
    const strong = [], other = [];
    groups.forEach((g, idx) => {
        const kids = Array.from(g.children).filter(isGlyphKid);
        if (!kids.length) return;
        const named = OCR_GROUP_NAMES.test(g.getAttribute('id') || '') || OCR_GROUP_NAMES.test(g.getAttribute('data-name') || '');
        const glyphKids = kids.filter(looksLikeGlyph).length;
        if (named) strong.push(idx);
        else if (glyphKids >= 3 && glyphKids >= kids.length * 0.5) other.push(idx);
    });
    // Берём только внешние группы: вложенные (отдельные буквы внутри подписи) в список не попадают
    const chosen = strong.length ? strong : other;
    const els = chosen.map(i => groups[i]);
    return chosen.filter((i, k) => !els.some((e2, k2) => k2 !== k && e2.contains(els[k])));
}

// Загрузка SVG
function ocrSetSvg(text, name) {
    try {
        const doc = ocrParse(text);
        ocrSource = text;
        ocrGroups = Array.from(doc.querySelectorAll('g'));
        ocrItems = [];
        document.getElementById('ocr-list').innerHTML = '';
        document.getElementById('ocr-progress').textContent = '';
        document.getElementById('ocr-download').style.display = 'none';
        document.getElementById('ocr-modes').style.display = 'none';
        const dz = document.getElementById('ocr-dropzone');
        dz.classList.add('active');
        dz.querySelector('p').textContent = name;
    } catch (e) {
        handleError(e);
    }
}

// ---- Геометрия надписей ----
// Заливка первого контура элемента: inline-стиль, атрибут, затем вычисленный стиль (классы из <style>)
function ocrEffectiveFill(el) {
    const shape = /^(path|polygon|rect|ellipse|circle|polyline)$/i.test(el.tagName) ? el : el.querySelector('path,polygon,rect,ellipse,circle,polyline');
    if (!shape) return '';
    const m = (shape.getAttribute('style') || '').match(/fill\s*:\s*([^;]+)/i);
    if (m) return m[1].trim().toLowerCase();
    const attr = (shape.getAttribute('fill') || '').trim().toLowerCase();
    if (attr) return attr;
    try { return (window.getComputedStyle(shape).fill || '').toLowerCase(); } catch (e) { return ''; }
}

// Светлый цвет заливки (белый и почти белый текст на цветных фигурах)
function ocrIsLight(el) {
    let v = '';
    const m = (el.getAttribute('style') || '').match(/fill\s*:\s*([^;]+)/i);
    if (m) v = m[1].trim().toLowerCase();
    else if (el.getAttribute('fill')) v = el.getAttribute('fill').trim().toLowerCase();
    else { try { v = (window.getComputedStyle(el).fill || '').toLowerCase(); } catch (e) { v = ''; } }
    let r, g, b;
    let mm = v.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
    if (mm) { r = +mm[1]; g = +mm[2]; b = +mm[3]; }
    else if ((mm = v.match(/^#([0-9a-f]{3})$/))) { r = parseInt(mm[1][0] + mm[1][0], 16); g = parseInt(mm[1][1] + mm[1][1], 16); b = parseInt(mm[1][2] + mm[1][2], 16); }
    else if ((mm = v.match(/^#([0-9a-f]{6})$/))) { r = parseInt(mm[1].slice(0, 2), 16); g = parseInt(mm[1].slice(2, 4), 16); b = parseInt(mm[1].slice(4, 6), 16); }
    else if (v === 'white') { r = g = b = 255; }
    else return false;
    return r >= 232 && g >= 232 && b >= 232;
}

// Светлые контуры букв вне найденных групп (например, номера на цветных фигурах)
function ocrCollectLightItems(excludeIdxs, startNumber) {
    const doc = ocrParse(ocrSource);
    const host = hiddenHost();
    const live = document.importNode(doc.documentElement, true);
    host.appendChild(live);
    const groups = Array.from(live.querySelectorAll('g'));
    const idxOf = new Map(groups.map((g, i) => [g, i]));
    const excluded = new Set(excludeIdxs.map(i => groups[i]));
    const vb = parseViewBox(live.getAttribute('viewBox')) || [0, 0, parseFloat(live.getAttribute('width')) || 0, parseFloat(live.getAttribute('height')) || 0];
    const docW = vb[2] || Infinity, docH = vb[3] || Infinity;
    const items = [];
    try {
        live.querySelectorAll('path').forEach(el => {
            const parent = el.parentNode;
            if (!parent || parent.tagName !== 'g') return;
            for (let p = parent; p && p.nodeType === 1; p = p.parentNode) {
                if (excluded.has(p) || /^(defs|clipPath|mask|symbol|pattern)$/i.test(p.tagName)) return;
            }
            if (!ocrIsLight(el)) return;
            let bb = null;
            try { bb = el.getBBox(); } catch (e) { bb = null; }
            if (!bb || !(bb.width >= 2) || !(bb.height >= 2)) return;
            const abs = svgAccumulatedMatrix(el);
            const absBox = ocrBoxByMatrix(bb, abs);
            if (absBox.width > docW * 0.08 || absBox.height > docH * 0.08) return;   // крупные белые фигуры не буквы
            const own = svgParseTransform(el.getAttribute('transform') || '');
            items.push({
                id: 'item-' + (startNumber + items.length + 1),
                groupIdx: idxOf.get(parent),
                childIndex: Array.prototype.indexOf.call(parent.children, el),
                bbox: absBox,
                parentBox: ocrBoxByMatrix(bb, own),
                exactAngle: Math.atan2(abs[1], abs[0]) * 180 / Math.PI,
                ownAngle: Math.atan2(own[1], own[0]) * 180 / Math.PI,
                light: true
            });
        });
    } finally {
        host.remove();
    }
    return items;
}

function ocrBoxByMatrix(b, m) {
    const pts = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
        .map(p => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]]);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

// Надписи выбранной группы: размеры считаем в живой копии документа (нужен getBBox)
function ocrCollectItems(groupIdx, startNumber) {
    const doc = ocrParse(ocrSource);
    const groups = Array.from(doc.querySelectorAll('g'));
    const group = groups[groupIdx];
    if (!group) throw new Error('Группа не найдена');

    const host = hiddenHost();
    const live = document.importNode(doc.documentElement, true);
    host.appendChild(live);
    const liveGroup = Array.from(live.querySelectorAll('g'))[groupIdx];
    const items = [];
    const vb = parseViewBox(live.getAttribute('viewBox')) || [0, 0, parseFloat(live.getAttribute('width')) || 0, parseFloat(live.getAttribute('height')) || 0];
    const docW = vb[2] || Infinity, docH = vb[3] || Infinity;
    try {
        Array.from(liveGroup.children).forEach((el, childIndex) => {
            if (/^(title|desc|defs|style|metadata)$/i.test(el.tagName)) return;
            if (/^(text|tspan)$/i.test(el.tagName)) { ocrSkipInfo.real++; return; }   // настоящий текст
            if (/^(circle|ellipse|rect|line|polyline|image|use)$/i.test(el.tagName)) { ocrSkipInfo.outline++; return; }   // не контуры букв
            let bb = null;
            try { bb = el.getBBox(); } catch (e) { bb = null; }
            if (!bb || !(bb.width > 0) || !(bb.height > 0)) return;
            // Линии и контуры без заливки: это не буквы
            if (ocrEffectiveFill(el) === 'none') { ocrSkipInfo.outline++; return; }
            const own = svgParseTransform(el.getAttribute('transform') || '');
            const abs = svgAccumulatedMatrix(el);
            const absBox = ocrBoxByMatrix(bb, abs);
            // Слишком большие фигуры (сцена, фон, контуры) не надписи
            if (absBox.width > docW * 0.3 || absBox.height > docH * 0.3) { ocrSkipInfo.big++; return; }
            let angle = Math.atan2(abs[1], abs[0]) * 180 / Math.PI;
            let ownAngle = Math.atan2(own[1], own[0]) * 180 / Math.PI;
            // Вытянутый по вертикали контур без поворота: скорее всего вертикальная надпись
            if (absBox.height > absBox.width * 2 && Math.abs(angle) < 1) { angle = 90; ownAngle = 90; }
            items.push({
                id: 'item-' + ((startNumber || 0) + items.length + 1),
                groupIdx: groupIdx,
                childIndex: childIndex,
                bbox: absBox,
                parentBox: ocrBoxByMatrix(bb, own),
                exactAngle: angle,
                ownAngle: ownAngle
            });
        });
    } finally {
        host.remove();
    }
    return items;
}

// ---- Картинка надписи: рисуем только её, в нужном масштабе, без соседних элементов ----
function ocrCropSvg(item, scale) {
    const small = item.bbox.width < 30 && item.bbox.height < 30;
    const pad = small ? 5 : 12;
    item.pad = pad;
    const b = item.bbox;
    const w = b.width + pad * 2, h = b.height + pad * 2;

    const doc = ocrCropDoc || ocrParse(ocrSource);
    const group = Array.from(doc.querySelectorAll('g'))[item.groupIdx];
    const el = group.children[item.childIndex];
    const parentM = svgAccumulatedMatrix(group); // transform родителей надписи
    const clone = el.cloneNode(true);
    const force = (n) => {
        if (n.nodeType !== 1) return;
        if (!/^g$/i.test(n.tagName)) n.setAttribute('style', 'fill:#000000;stroke:none');
        Array.from(n.children).forEach(force);
    };
    force(clone);
    const inner = new XMLSerializer().serializeToString(clone);
    // Надпись сдвинута в начало картинки: одинаковые подписи в разных местах дают одинаковые картинки
    const r6 = v => Math.round(v * 1e5) / 1e5;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + r6(w) + ' ' + r6(h) + '" width="' + Math.ceil(w * scale) +
        '" height="' + Math.ceil(h * scale) + '"><rect x="0" y="0" width="' + r6(w) + '" height="' + r6(h) + '" fill="#ffffff"/>' +
        '<g transform="translate(' + r6(pad - b.x) + ' ' + r6(pad - b.y) + ')"><g transform="matrix(' + parentM.map(r6).join(' ') + ')">' + inner + '</g></g></svg>';
}

function ocrSvgToImage(svg) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Не удалось нарисовать надпись')); };
        img.src = url;
    });
}

// Возвращает data URL картинки надписи (белый фон, чёрные контуры)
async function ocrRenderCrop(item) {
    // Масштаб 3x, но картинка не больше ~900 px: большие объекты иначе делают распознавание очень медленным
    const scale = Math.min(3, 900 / Math.max(item.bbox.width + 24, item.bbox.height + 24));
    const svg = ocrCropSvg(item, scale);
    const img = await ocrSvgToImage(svg);
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
}

function ocrImageFromUrl(url) {
    return new Promise(resolve => { const img = new Image(); img.onload = () => resolve(img); img.src = url; });
}

async function ocrRotate(url, angle) {
    if (Math.abs(angle) < 0.5) return url;
    const img = await ocrImageFromUrl(url);
    const rad = angle * Math.PI / 180;
    const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    const c = document.createElement('canvas');
    c.width = Math.ceil(img.width * cos + img.height * sin);
    c.height = Math.ceil(img.width * sin + img.height * cos);
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, c.width, c.height);
    x.translate(c.width / 2, c.height / 2);
    x.rotate(rad);
    x.drawImage(img, -img.width / 2, -img.height / 2);
    return c.toDataURL('image/png');
}

async function ocrThreshold(url, threshold) {
    const img = await ocrImageFromUrl(url);
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    const data = x.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < data.data.length; i += 4) {
        const gray = 0.299 * data.data[i] + 0.587 * data.data[i + 1] + 0.114 * data.data[i + 2];
        data.data[i] = data.data[i + 1] = data.data[i + 2] = gray > threshold ? 255 : 0;
    }
    x.putImageData(data, 0, 0);
    return c.toDataURL('image/png');
}

// Добавляет точку справа: одиночные символы (единицы) иначе не распознаются
async function ocrPadWithDot(url) {
    const img = await ocrImageFromUrl(url);
    const c = document.createElement('canvas');
    c.width = img.width + 40;
    c.height = img.height;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0);
    x.fillStyle = '#000000';
    x.font = 'bold 24px Arial';
    x.fillText('.', img.width + 10, img.height - 10);
    return c.toDataURL('image/png');
}

// Распознавание одной надписи: перебор поворотов и порогов (как в исходном OCR), с ранним выходом
async function ocrRecognizeItem(worker, item) {
    const small = item.bbox.width < 28 && item.bbox.height < 28;
    const vertical = item.bbox.height > item.bbox.width * 1.2;
    const angles = (small && !vertical) ? [0] : [0, 90, -90, 180, 270];
    let bestText = '', bestConf = 0;
    for (const threshold of [185, 140, 220]) {
        for (const angle of angles) {
            const oriented = await ocrRotate(item.imgDataUrl, angle);
            const clean = await ocrThreshold(oriented, threshold);
            const res = await worker.recognize(clean);
            let text = String(res.data.text || '').replace(/[\n\r]+/g, ' ').trim();
            let conf = res.data.confidence;
            if (text.length === 0) {
                const resDot = await worker.recognize(await ocrPadWithDot(clean));
                const textDot = String(resDot.data.text || '').replace(/[\n\r]+/g, ' ').trim();
                if (textDot.includes('.')) { text = textDot.replace('.', '').trim(); conf = resDot.data.confidence; }
            }
            // Вертикальную единицу движок принимает за "="
            if (text === '=' && vertical) { text = item.bbox.width > 12 ? '11' : '1'; conf = 98; }
            if (conf > bestConf && text.length > 0) { bestConf = conf; bestText = text; }
            if (bestConf > 92) break;
        }
        if (bestConf > 85) break;
    }
    const clean = bestText
        .replace(/[^\w\s.,!?\-+=/\\().\u0400-\u04FF]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return { text: clean, conf: clean ? bestConf : 0 };
}

function ocrLoadEngine() {
    return new Promise((resolve, reject) => {
        if (window.Tesseract) { resolve(); return; }
        const s = document.createElement('script');
        s.src = OCR_ENGINE_URL;
        s.onload = () => resolve();
        s.onerror = () => reject(new Error('Не удалось загрузить распознавание (нужен интернет)'));
        document.head.appendChild(s);
    });
}

// Оформление строки: пусто (красный), сомнительно (оранжевый); флажок «заменять» по умолчанию стоит у уверенных
function ocrMarkRow(item) {
    const input = document.getElementById('input-' + item.id);
    const use = document.getElementById('use-' + item.id);
    if (!input || !use) return;
    const has = !!input.value.trim();
    const low = has && typeof item.conf === 'number' && item.conf < OCR_MIN_CONF && !item.edited;
    input.classList.toggle('empty', !has);
    input.classList.toggle('low', low);
    if (!has) use.checked = false;
    else if (!use.dataset.touched && !item.edited) use.checked = !low;
}

function ocrToSentenceCase(t) {
    return t ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : t;
}

// Рамка вокруг выбранной надписи на превью (в скачиваемый файл не попадает)
function ocrDrawHighlight() {
    const svg = document.querySelector('#previewContainer svg');
    if (!svg) return;
    const old = svg.querySelector('#ocr-hl');
    if (old) old.remove();
    const item = ocrItems.find(it => it.id === ocrFocusId);
    if (!item) return;
    const pad = Math.max(2, Math.min(item.bbox.width, item.bbox.height) * 0.3);
    const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    r.setAttribute('id', 'ocr-hl');
    r.setAttribute('x', item.bbox.x - pad);
    r.setAttribute('y', item.bbox.y - pad);
    r.setAttribute('width', item.bbox.width + pad * 2);
    r.setAttribute('height', item.bbox.height + pad * 2);
    r.setAttribute('fill', 'none');
    r.setAttribute('stroke', '#ff3b30');
    r.setAttribute('stroke-width', '2');
    r.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(r);
}

// Превью: результат, оригинал или наложение распознанного текста (красным) на контуры
function ocrRenderPreview() {
    if (!ocrItems.length) return;
    try {
        const res = ocrBuildResult();
        // Скачивается всегда результат с заменой, независимо от режима просмотра
        if (res.replaced) { currentSvgResult = res.svg; window.lastResultSvg = res.svg; }
        let shown = res.svg;
        if (ocrMode === 'original') shown = ocrSource;
        else if (ocrMode === 'overlay') shown = ocrBuildResult({ overlay: true }).svg;
        else if (!res.replaced) return;
        document.getElementById('previewContainer').innerHTML = sanitizeForPreview(shown);
        document.getElementById('ocr-download').style.display = res.replaced ? 'block' : 'none';
        ocrDrawHighlight();
    } catch (e) {
        handleError(e);
    }
}

function ocrLivePreview() {
    ocrRenderPreview();
}

function ocrSetMode(mode) {
    ocrMode = mode;
    document.querySelectorAll('#ocr-modes button').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    ocrRenderPreview();
}

function ocrScheduleLive() {
    clearTimeout(ocrLiveTimer);
    ocrLiveTimer = setTimeout(ocrLivePreview, 350);
}

function ocrProgress(text) {
    document.getElementById('ocr-progress').textContent = text;
}

// Список надписей: картинка и поле для правки
function ocrRenderList() {
    const list = document.getElementById('ocr-list');
    list.innerHTML = '';
    ocrItems.forEach((item, i) => {
        const row = document.createElement('div');
        row.className = 'ocr-row';
        row.id = 'row-' + item.id;
        const num = document.createElement('span');
        num.className = 'ocr-num';
        num.textContent = '#' + (i + 1);
        const img = document.createElement('img');
        img.src = item.imgDataUrl;
        img.alt = '';
        const input = document.createElement('input');
        input.type = 'text';
        input.id = 'input-' + item.id;
        input.placeholder = 'Не распознано: введите текст';
        input.value = '';
        input.className = 'empty';
        const use = document.createElement('input');
        use.type = 'checkbox';
        use.id = 'use-' + item.id;
        use.title = 'Заменить контуры этим текстом';
        use.addEventListener('change', () => { use.dataset.touched = '1'; ocrScheduleLive(); });
        input.addEventListener('input', () => {
            // Ручная правка: текст нужен, включаем замену
            item.edited = true;
            if (input.value.trim()) use.checked = true;
            ocrMarkRow(item);
            ocrScheduleLive();
        });
        input.addEventListener('focus', () => { ocrFocusId = item.id; ocrDrawHighlight(); });
        img.addEventListener('click', () => input.focus());
        row.appendChild(num);
        row.appendChild(img);
        row.appendChild(input);
        row.appendChild(use);
        list.appendChild(row);
    });
}

async function ocrStart() {
    if (ocrBusy) return;
    try {
        if (!ocrSource) throw new Error('Сначала загрузите SVG или возьмите результат конвертера');
        const doc = ocrParse(ocrSource);
        const groupIdxs = ocrFindGroups(doc);

        ocrBusy = true;
        ocrProgress('Ищу надписи…');
        ocrSkipInfo = { real: 0, outline: 0, big: 0 };
        ocrItems = [];
        groupIdxs.forEach(gi => { ocrItems = ocrItems.concat(ocrCollectItems(gi, ocrItems.length)); });
        // Светлый текст вне групп (белые номера на цветных фигурах)
        ocrItems = ocrItems.concat(ocrCollectLightItems(groupIdxs, ocrItems.length));
        if (!ocrItems.length) {
            const real = Array.from(doc.querySelectorAll('text')).filter(t => (t.textContent || '').trim()).length;
            throw new Error(real ? 'Текст в схеме уже настоящий (' + real + ' элементов), OCR не нужен' : 'Не найдены надписи-контуры: нет групп с контурами букв и светлого текста. Если буквы лежат отдельными путями, сгруппируйте каждую подпись');
        }
        if (ocrItems.length > 5000) throw new Error('Слишком много объектов (' + ocrItems.length + '): распознавание займёт слишком много времени. Оставьте в файле только группу с подписями');
        ocrCropDoc = ocrParse(ocrSource);
        ocrGroups = Array.from(ocrCropDoc.querySelectorAll('g'));

        // Картинки надписей (по несколько штук параллельно)
        let rendered = 0;
        const renderQueue = ocrItems.slice();
        await Promise.all(Array.from({ length: 6 }, async () => {
            while (renderQueue.length) {
                const it = renderQueue.shift();
                it.imgDataUrl = await ocrRenderCrop(it);
                ocrProgress('Готовлю картинки: ' + (++rendered) + '/' + ocrItems.length);
            }
        }));
        ocrRenderList();

        ocrProgress('Загружаю распознавание…');
        await ocrLoadEngine();
        const workerCount = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2));
        const workers = [];
        for (let k = 0; k < workerCount; k++) {
            const w = await Tesseract.createWorker('rus+eng');
            await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: OCR_WHITELIST });
            workers.push(w);
        }

        // Одинаковые картинки распознаём один раз
        const cache = new Map();
        const queue = ocrItems.slice();
        let done = 0;
        const sentence = OCR_SENTENCE_CASE;
        await Promise.all(workers.map(async (worker) => {
            while (queue.length) {
                const item = queue.shift();
                const input = document.getElementById('input-' + item.id);
                try {
                    let res;
                    if (cache.has(item.imgDataUrl)) res = await cache.get(item.imgDataUrl);
                    else {
                        const p = ocrRecognizeItem(worker, item);
                        cache.set(item.imgDataUrl, p);
                        res = await p;
                    }
                    const text = res.text;
                    item.conf = res.conf;
                    if (input) input.value = (sentence && text) ? ocrToSentenceCase(text) : (text || '');
                    ocrMarkRow(item);
                } catch (err) {
                    console.error('Ошибка распознавания', item.id, err);
                }
                ocrProgress('Распознано: ' + (++done) + '/' + ocrItems.length);
            }
        }));
        await Promise.all(workers.map(w => w.terminate().catch(() => {})));

        ocrItems.forEach(ocrMarkRow);
        ocrProgress('');
        document.getElementById('ocr-modes').style.display = 'flex';
        ocrSetMode(ocrMode);
        const modes = document.getElementById('ocr-modes');
        if (modes.scrollIntoView) modes.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {
        ocrProgress('');
        handleError(e);
    } finally {
        ocrBusy = false;
        ocrCropDoc = null;
    }
}

// Замена контуров на <text>
function ocrBuildResult(opts) {
    opts = opts || {};
    const doc = ocrParse(ocrSource);
    const allGroups = Array.from(doc.querySelectorAll('g'));
    const kidsByGroup = new Map();
    const fontFamily = OCR_FONT;
    const fontSize = OCR_FONT_SIZE;
    const color = opts.overlay ? '#ff3b30' : OCR_COLOR;
    const autoSize = false;
    let replaced = 0;

    ocrItems.forEach(item => {
        const input = document.getElementById('input-' + item.id);
        const use = document.getElementById('use-' + item.id);
        const value = input ? input.value.trim() : '';
        if (!kidsByGroup.has(item.groupIdx)) kidsByGroup.set(item.groupIdx, Array.from(allGroups[item.groupIdx].children));
        const el = kidsByGroup.get(item.groupIdx)[item.childIndex];
        if (!value || !el || !el.parentNode || (use && !use.checked)) return;

        const pb = item.parentBox;
        const cx = pb.x + pb.width / 2;
        const cy = pb.y + pb.height * 0.78;
        let angle = item.ownAngle;
        if (value.length === 1) angle = 0; // одиночный символ всегда прямо

        let size = Math.max(6, fontSize);
        if (autoSize) {
            const sideways = Math.abs(Math.abs(angle) - 90) < 45;
            const capHeight = sideways ? pb.width : pb.height;
            size = Math.max(6, Math.round(capHeight / 0.72));
        }

        const t = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
        t.setAttribute('x', String(Math.round(cx * 100) / 100));
        t.setAttribute('y', String(Math.round(cy * 100) / 100));
        t.setAttribute('font-family', fontFamily);
        t.setAttribute('font-size', size + 'px');
        t.setAttribute('fill', color);
        t.setAttribute('text-anchor', 'middle');
        t.textContent = value;
        if (Math.abs(angle) > 0.5) t.setAttribute('transform', 'rotate(' + angle + ' ' + t.getAttribute('x') + ' ' + t.getAttribute('y') + ')');
        if (opts.overlay) el.parentNode.insertBefore(t, el.nextSibling);   // наложение: контуры остаются
        else el.parentNode.replaceChild(t, el);
        replaced++;
    });
    return { svg: groupTextsToLetters(new XMLSerializer().serializeToString(doc)), replaced: replaced };
}

function ocrDownload() {
    downloadCurrentResult('ocr-result.svg');
}

function ocrClear() {
    clearTimeout(ocrLiveTimer);
    ocrFocusId = null;
    ocrSource = '';
    ocrGroups = [];
    ocrItems = [];
    document.getElementById('ocr-file').value = '';
    const dzc = document.getElementById('ocr-dropzone');
    dzc.classList.remove('active');
    dzc.querySelector('p').textContent = 'Перетащите SVG со схемой';
    document.getElementById('ocr-list').innerHTML = '';
    document.getElementById('ocr-progress').textContent = '';
    document.getElementById('ocr-download').style.display = 'none';
    document.getElementById('ocr-modes').style.display = 'none';
    ocrMode = 'result';
    clearResult();
}

document.addEventListener('DOMContentLoaded', initOcr);
