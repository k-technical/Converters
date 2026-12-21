// ==UserScript==
// @name         widget-hook
// @description  Перехватывает данные страницы (после расшифровки) и отдаёт их конвертеру
// @match        https://*.intickets.ru/*
// @run-at       document-start
// @inject-into  page
// ==/UserScript==
// Работает в контексте страницы: данные приходят зашифрованными и расшифровываются самой страницей,
// поэтому их можно взять только в момент разбора JSON.
(function () {
    if (window.__widgetHook) return;
    window.__widgetHook = true;

    const VERSION = '5';
    const WAIT_SVG_MS = 4000; // сколько ждём подложку после того, как найдены данные
    let best = null;          // данные: [[сектора], [места]]
    let bestSvg = '';         // самая большая подложка (SVG) среди ответов страницы
    const allSvgs = [];       // все SVG-ответы страницы (слои подложки), от больших к малым
    const jsonLog = [];       // сводка по разобранным JSON (для диагностики)
    const svgLog = [];        // сводка по SVG-ответам
    let timer = null;
    let sent = false;

    // Совместимость: массив jl с найденными данными (для ручной команды в консоли)
    window.jl = window.jl || [];

    function isSeatData(r) {
        return Array.isArray(r) && Array.isArray(r[0]) && Array.isArray(r[1]) && r[1].length > 20 &&
            Array.isArray(r[1][0]) && r[1][0].length === 6 && typeof r[1][0][1] === 'string' &&
            typeof r[1][0][3] === 'number' && typeof r[1][0][4] === 'number';
    }

    // Краткая запись данных: длинные строки и массивы сокращаются, видна только форма
    function brief(v, d) {
        d = d || 0;
        if (typeof v === 'string') return JSON.stringify(v.length > 40 ? v.slice(0, 40) + '…[' + v.length + ']' : v);
        if (Array.isArray(v)) {
            if (d > 5) return '[…]';
            return '[' + v.slice(0, 8).map(x => brief(x, d + 1)).join(',') + (v.length > 8 ? ',…(' + v.length + ')' : '') + ']';
        }
        if (v && typeof v === 'object') {
            if (d > 5) return '{…}';
            return '{' + Object.keys(v).slice(0, 12).map(k => JSON.stringify(k) + ':' + brief(v[k], d + 1)).join(',') + '}';
        }
        return JSON.stringify(v);
    }

    // Все сектора одной строкой: название, число мест, форма записи (так видно, где у сектора лежит контур)
    function sectorsSummary() {
        try {
            if (!best) return '-';
            return best[0].map(rec => '  ' + JSON.stringify(rec[1]) + ' | мест ' + best[1].filter(x => String(x[5]) === String(rec[0])).length + ' | ' + brief(rec.slice(2))).join('\n');
        } catch (e) { return 'не удалось: ' + (e && e.message || e); }
    }

    // Что нарисовано на самой странице: встроенные SVG и картинки SVG (контуры секторов могут быть там, а не в ответах fetch/XHR)
    function domSummary() {
        try {
            const cut = u => String(u || '').split('?')[0].split('#')[0].slice(0, 140);
            const cnt = (el, t) => el.querySelectorAll(t).length;
            const inl = Array.from(document.querySelectorAll('svg')).filter(x => !x.closest('#__widget_hook')).slice(0, 8)
                .map(x => '  встроенный svg: path ' + cnt(x, 'path') + ', polygon ' + cnt(x, 'polygon') + ', rect ' + cnt(x, 'rect') + ', circle ' + cnt(x, 'circle') + ', text ' + cnt(x, 'text') + ' | class="' + (x.getAttribute('class') || '') + '"');
            const ext = Array.from(document.querySelectorAll('img, object, image, embed')).map(e => cut(e.currentSrc || e.src || e.data || e.getAttribute('href') || e.getAttribute('xlink:href')))
                .filter(u => /\.svg|^data:image\/svg/i.test(u)).slice(0, 8).map(u => '  картинка svg: ' + u);
            return '\nна странице: встроенных svg ' + inl.length + ', картинок svg ' + ext.length + (inl.concat(ext).length ? '\n' + inl.concat(ext).join('\n') : '');
        } catch (e) { return '\nна странице: не удалось прочитать (' + (e && e.message || e) + ')'; }
    }

    function debugText() {
        return 'Диагностика widget-hook (версия ' + VERSION + ')\n' + location.origin + location.pathname +
            '\nнайдены данные мест: ' + (best ? best[1].length + ' мест, секторов ' + best[0].length : 'нет') +
            '\nэлементов данных верхнего уровня: ' + (best ? best.length : '-') +
            '\nвсе сектора (название | мест | форма записи):\n' + sectorsSummary() +
            '\nсамая длинная запись сектора: ' + (best && best[0].length ? JSON.stringify(best[0].slice().sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0]).slice(0, 700) : '-') +
            (best && best.length > 2 ? '\nостальные массивы данных: ' + JSON.stringify(best.slice(2)).slice(0, 700) : '') +
            '\nпример записи места: ' + (best && best[1][0] ? JSON.stringify(best[1][0]) : '-') +
            '\nSVG-ответов: ' + allSvgs.length + '\n' + svgLog.join('\n') + domSummary() +
            '\nJSON-ответов (больше 1500 симв.): ' + jsonLog.length + '\n' + jsonLog.join('\n');
    }

    function badge(text, payload) {
        if (!document.body) { document.addEventListener('DOMContentLoaded', () => badge(text, payload)); return; }
        let b = document.getElementById('__widget_hook');
        if (!b) {
            b = document.createElement('div');
            b.id = '__widget_hook';
            b.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;background:#0d1117;color:#c9d1d9;' +
                'border:1px solid #3fb950;border-radius:8px;padding:10px 14px;font:13px -apple-system,Segoe UI,sans-serif;max-width:300px';
            document.body.appendChild(b);
        }
        b.textContent = text;
        const dbg = document.createElement('button');
        dbg.textContent = 'Копировать диагностику';
        dbg.style.cssText = 'display:block;margin-top:8px;padding:6px 10px;border-radius:6px;border:1px solid #30363d;background:#161b22;color:#8b949e;cursor:pointer';
        dbg.onclick = () => navigator.clipboard.writeText(debugText()).then(() => { dbg.textContent = 'Скопировано ✓'; });
        b.appendChild(dbg);
        if (payload) {
            const btn = document.createElement('button');
            btn.textContent = 'Копировать для конвертера';
            btn.style.cssText = 'display:block;margin-top:8px;padding:6px 10px;border-radius:6px;border:1px solid #58a6ff;background:#161b22;color:#58a6ff;cursor:pointer';
            btn.onclick = () => navigator.clipboard.writeText(JSON.stringify(payload)).then(() => { btn.textContent = 'Скопировано ✓'; });
            b.appendChild(btn);
        }
    }

    function getOpener() {
        if (window.opener) return window.opener;
        try { return window.top.opener; } catch (e) { return null; }
    }

    function flush() {
        if (sent || !best) return;
        sent = true;
        const payload = { type: 'inti-data', json: JSON.stringify(best), svg: bestSvg, svgs: allSvgs.slice(0, 4) };
        const op = getOpener();
        if (op) {
            op.postMessage(payload, '*');
            badge('Отправлено в конвертер ✓ (мест: ' + best[1].length + (allSvgs.length > 1 ? ', слоёв подложки: ' + Math.min(4, allSvgs.length) : (bestSvg ? ', подложка найдена' : ', без подложки')) + ')');
        } else {
            badge('Нет связи с конвертером. Откройте страницу кнопкой из конвертера или скопируйте данные.', payload);
        }
    }

    function onSeatData(r) {
        if (best && best[1].length >= r[1].length) return;
        best = r;
        window.jl.length = 0;
        window.jl.push(r);
        badge('Данные найдены (мест: ' + r[1].length + '), жду подложку…');
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, WAIT_SVG_MS);
    }

    // Разбор JSON: страница вызывает его уже для расшифрованных данных
    const JP = JSON.parse;
    JSON.parse = function () {
        const r = JP.apply(this, arguments);
        try {
            if (isSeatData(r)) onSeatData(r);
            const raw = arguments[0];
            if (typeof raw === 'string' && raw.length > 1500 && jsonLog.length < 60) {
                jsonLog.push(raw.length + ' симв. | ' + (Array.isArray(r) ? 'массив ' + r.length : 'объект: ' + Object.keys(r || {}).slice(0, 10).join(',')) + ' | ' + raw.slice(0, 90).replace(/\s+/g, ' '));
            }
        } catch (e) { /* не мешаем странице */ }
        return r;
    };

    // Подложка: самый большой SVG среди ответов страницы
    function checkText(t) {
        if (typeof t !== 'string' || t.length < 1500) return;
        if (/<svg[\s>]/i.test(t.slice(0, 2000))) {
            if (!allSvgs.includes(t)) {
                allSvgs.push(t);
                allSvgs.sort((a, b) => b.length - a.length);
                if (svgLog.length < 30) svgLog.push(t.length + ' симв. | ' + (t.match(/<(path|rect|circle|text|g)\b/g) || []).length + ' элементов | ' + t.slice(0, 120).replace(/\s+/g, ' '));
            }
            if (t.length > bestSvg.length) bestSvg = t;
            if (best && !sent) { if (timer) clearTimeout(timer); timer = setTimeout(flush, 600); }
        }
    }

    try {
        const FT = window.fetch;
        window.fetch = function () {
            const p = FT.apply(this, arguments);
            p.then(res => { try { res.clone().text().then(checkText).catch(() => {}); } catch (e) { /* пропускаем */ } }).catch(() => {});
            return p;
        };
        const XS = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.send = function () {
            this.addEventListener('load', () => { try { checkText(this.responseText); } catch (e) { /* не текстовый ответ */ } });
            return XS.apply(this, arguments);
        };
    } catch (e) { /* без перехвата подложки: её можно загрузить вручную */ }
})();
