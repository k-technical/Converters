// Модуль rado: JSON -> SVG
let radoJsonData = null;
let radoJsonLoaded = false;
let radoFileName = '';

function initRado() {
    // Принимает один или два файла сразу (основной файл и файл события)
    setupDropzone('rado-dropzone', 'rado-file', readRadoFiles, true);
}

// Разбор файла: основной (descriptor.entities) или файл события (подсказываем, какой файл нужен)
function radoParse(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (jsonError) {
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (!jsonMatch) throw new Error('Файл не содержит валидный JSON');
        parsed = JSON.parse(jsonMatch[0]);
    }
    if (parsed.descriptor && parsed.descriptor.entities) return parsed.descriptor;
    if (parsed.entities) return parsed;
    // имя поля чужого сервиса записано с экранированием: так оно не встречается в тексте исходников
    const fileId = parsed.event && parsed.event['placeSch\u0065meId'];
    if (fileId) {
        throw new Error('Это файл события, в нём нет мест. Нужен основной файл с номером ' + fileId);
    }
    throw new Error('Не найдено поле "entities"');
}

function radoApply(text, name) {
    try {
        radoJsonData = radoParse(text);
        radoJsonLoaded = true;
        radoFileName = name;
        const dropzone = document.getElementById('rado-dropzone');
        dropzone.classList.add('active');
        dropzone.querySelector('p').textContent = name;
        const fileName = document.getElementById('rado-file-name');
        const stats = getRadoStats(radoJsonData);
        fileName.textContent = 'Загружен: ' + name + ' (' + stats.seats + ' мест)';
        fileName.style.display = 'block';
        return true;
    } catch (err) {
        setStatus('Ошибка: ' + err.message, true);
        return false;
    }
}

async function readRadoFiles(files) {
    for (const file of files) {
        const text = (await file.text()).replace(/^\uFEFF/, '').trim();
        if (radoApply(text, file.name)) { /* основной файл найден */ }
    }
    // Основной файл загружен: сразу строим SVG
    if (radoJsonLoaded) processRado();
}


function radoApplyBundle(d) {
    if (!d || typeof d.json !== 'string') { setStatus('Неверный формат данных от помощника', true); return; }
    if (radoApply(d.json, 'со страницы')) processRado();
}




function getRadoStats(data) {
    let seats = 0;
    let rows = 0;
    let zones = 0;
    let entities = 0;
    
    if (data && data.entities) {
        entities = data.entities.length;
        data.entities.forEach(entity => {
            if (entity.type === 'entranceBlock') {
                zones++;
            }
            if (entity.type === 'rowBlock' && entity.rows) {
                rows += entity.rows.length;
                entity.rows.forEach(row => {
                    if (row.seats) {
                        seats += row.seats.filter(s => s.type !== 'noseat').length;
                    }
                });
            }
        });
    }
    
    return { seats, rows, zones, entities };
}

function processRado() {
    try {
        if (!radoJsonLoaded || !radoJsonData) {
            throw new Error('Загрузите JSON');
        }

        const result = buildRadoSVG(radoJsonData);
        
        if (!result) {
            throw new Error('Ошибка построения SVG');
        }
        
        showPreview(result);
        
        const stats = getRadoStats(radoJsonData);
        setStatus('Готово: ' + stats.seats + ' мест, ' + stats.rows + ' рядов, ' + stats.zones + ' зон');
        document.getElementById('rado-download').style.display = 'block';

    } catch (e) {
        handleError(e);
    }
}

function buildRadoSVG(data) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.setAttribute('viewBox', '0 0 3000 1600');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.style.backgroundColor = '#ffffff';
    // Подключаем к невидимому контейнеру, чтобы getBBox работал
    const host = hiddenHost();
    host.appendChild(svg);

    // Тексты, которые уже есть отдельными textBlock (чтобы не дублировать их подписью входа)
    const labelTexts = new Set((data.entities || []).filter(e => e.type === 'textBlock' && e.text).map(e => String(e.text).trim()));

    if (data.entities) {
        data.entities.forEach(entity => {
            switch (entity.type) {
                case 'entranceBlock':
                    drawRadoEntranceBlock(svg, entity, ns, labelTexts);
                    break;
                case 'pathBlock':
                    drawRadoPathBlock(svg, entity, ns);
                    break;
                case 'rowBlock':
                    drawRadoRowBlock(svg, entity, ns);
                    break;
                case 'textBlock':
                    drawRadoTextBlock(svg, entity, ns);
                    break;
                default:
                    console.warn('Неизвестный тип:', entity.type);
            }
        });
    }
    
    // viewBox по размеру содержимого (если измерить нельзя, остаётся 0 0 3000 1600)
    try {
        const bb = svg.getBBox();
        if (bb.width > 0 && bb.height > 0) {
            const p = 20;
            svg.setAttribute('viewBox', (bb.x - p) + ' ' + (bb.y - p) + ' ' + (bb.width + 2 * p) + ' ' + (bb.height + 2 * p));
        }
    } catch (e) { /* оставляем стандартный viewBox */ }

    // Масштаб под размер места: коэффициент, увеличение и итоговое место 12 px
    const seatCircles = Array.from(svg.querySelectorAll('circle'));
    if (seatCircles.length > 0) applySeatScale({ documentElement: svg }, seatCircles);

    const serializer = new XMLSerializer();
    const result = serializer.serializeToString(svg);
    host.remove();
    return result;
}

function drawRadoEntranceBlock(parent, entity, ns, labelTexts) {
    try {
        const group = document.createElementNS(ns, 'g');
        group.setAttribute('id', sectorTitle(entity.name, 'entrance-' + entity.id));
        parent.appendChild(group); // сначала в DOM, чтобы getBBox работал
        
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', entity.points);
        path.setAttribute('fill', entity.color || '#cccccc');
        path.setAttribute('stroke', entity.stroke?.color || 'none');
        path.setAttribute('stroke-width', String(entity.stroke?.width || 0));
        path.setAttribute('opacity', String(entity.fill?.opacity || 1));
        
        group.appendChild(path);
        
        // Если такая же подпись уже есть отдельным textBlock, второй раз её не рисуем
        if (entity.name && !(labelTexts && labelTexts.has(String(entity.name).trim()))) {
            const text = document.createElementNS(ns, 'text');
            text.textContent = entity.name;
            text.setAttribute('fill', '#333');
            text.setAttribute('font-size', '24px');
            text.setAttribute('font-weight', 'bold');
            text.setAttribute('font-family', 'Arial, sans-serif');
            
            try {
                const bbox = path.getBBox ? path.getBBox() : { x: 0, y: 0, width: 200, height: 50 };
                text.setAttribute('x', String(bbox.x + bbox.width / 2));
                text.setAttribute('y', String(bbox.y + bbox.height / 2 + 8));
                text.setAttribute('text-anchor', 'middle');
            } catch(e) {
                text.setAttribute('x', '1500');
                text.setAttribute('y', '800');
                text.setAttribute('text-anchor', 'middle');
            }
            
            group.appendChild(text);
        }
    } catch(e) {
        console.warn('Ошибка entranceBlock:', e);
    }
}

function drawRadoPathBlock(parent, entity, ns) {
    try {
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', entity.points);
        path.setAttribute('fill', entity.fill?.color || 'none');
        path.setAttribute('stroke', entity.stroke?.color || '#e2e2e2');
        path.setAttribute('stroke-width', String(entity.stroke?.width || 1));
        if (entity.stroke?.linecap) {
            path.setAttribute('stroke-linecap', entity.stroke.linecap);
        }
        if (entity.stroke?.linejoin) {
            path.setAttribute('stroke-linejoin', entity.stroke.linejoin);
        }
        if (entity.fill?.opacity != null) {
            path.setAttribute('fill-opacity', String(entity.fill.opacity));
        }
        if (entity.stroke?.opacity != null) {
            path.setAttribute('stroke-opacity', String(entity.stroke.opacity));
        }
        
        parent.appendChild(path);
    } catch(e) {
        console.warn('Ошибка pathBlock:', e);
    }
}

function drawRadoRowBlock(parent, entity, ns) {
    try {
        if (!entity.rows || entity.rows.length === 0) return;
        
        // Создаём группу для стола
        const group = document.createElementNS(ns, 'g');
        const groupName = sectorTitle(entity.name, 'Стол_' + entity.id);
        group.setAttribute('id', groupName);
        group.setAttribute('class', 'sector-group');
        
        const seatSize = 10;
        const seatSpacing = 14;
        const rowSpacing = 30;

        // Поворот и радиус ряда пока не учитываются: предупреждаем, чтобы это не прошло незамеченным
        if (entity.rotation) addWarn('Блок «' + groupName + '»: поворот ' + entity.rotation + '° не учитывается');
        if (entity.radius) addWarn('Блок «' + groupName + '»: изгиб рядов (radius ' + entity.radius + ') не учитывается');
        
        const blockX = entity.x || 0;
        const blockY = entity.y || 0;
        
        // Проверяем, есть ли явные координаты у мест
        const hasExplicitCoords = entity.rows.some(row => 
            row.seats && row.seats.some(seat => seat.position)
        );
        
        if (hasExplicitCoords) {
            entity.rows.forEach((row, rowIdx) => {
                const rowNumber = rowIdx + 1;
                
                if (row.seats) {
                    row.seats.forEach(seat => {
                        if (seat.type !== 'noseat') {
                            const pos = seat.position || { x: 0, y: 0 };
                            const seatId = seat._originalName || seat.name || String(rowNumber);
                            const circle = document.createElementNS(ns, 'circle');
                            // position в данных - левый верхний угол клетки места (как и в сетке ниже), центр на seatSize правее и ниже
                            circle.setAttribute('cx', String((pos.x || 0) + seatSize));
                            circle.setAttribute('cy', String((pos.y || 0) + seatSize));
                            circle.setAttribute('r', String(seatR(seatSize)));
                            circle.setAttribute('fill', 'none');
                            circle.setAttribute('stroke', '#AEAEAE');
                            circle.setAttribute('stroke-width', '1');
                            circle.setAttribute('id', fmtId((row.name || rowNumber), seatId, false));
                            
                            group.appendChild(circle);
                        }
                    });
                }
            });
            parent.appendChild(group);
            return;
        }
        
        // Нет явных координат — используем сетку
        entity.rows.forEach((row, rowIdx) => {
            const rowNumber = rowIdx + 1;
            const y = blockY + rowIdx * (seatSize * 2 + rowSpacing);
            
            if (row.seats) {
                let x = blockX;
                row.seats.forEach(seat => {
                    if (seat.type !== 'noseat') {
                        const seatId = seat._originalName || seat.name || String(rowNumber);
                        const circle = document.createElementNS(ns, 'circle');
                        circle.setAttribute('cx', String(x + seatSize));
                        circle.setAttribute('cy', String(y + seatSize));
                        circle.setAttribute('r', String(seatR(seatSize)));
                        circle.setAttribute('fill', 'none');
                        circle.setAttribute('stroke', '#AEAEAE');
                        circle.setAttribute('stroke-width', '1');
                        circle.setAttribute('id', fmtId((row.name || rowNumber), seatId, false));
                        
                        group.appendChild(circle);
                    }
                    x += seatSize * 2 + seatSpacing;
                });
            }
        });
        
        parent.appendChild(group);
    } catch(e) {
        console.warn('Ошибка rowBlock:', e);
    }
}

// fontSize приходит строкой вида "19.12px": берём число и добавляем px один раз
function radoFontPx(v, def) {
    const n = parseFloat(v);
    return (isFinite(n) && n > 0) ? n : def;
}

// y в textBlock - не базовая линия текста, а верх блока с отступом (по данным Radario подписи иначе уезжают вверх на ~12).
// Смещение подобрано по реальным данным: базовая линия = y + 10 + 0.15 x размер шрифта. Для точной формулы нужны поля блока из файла данных.
function radoTextBaselineShift(fontPx) {
    return 10 + 0.15 * fontPx;
}

function drawRadoTextBlock(parent, entity, ns) {
    try {
        const x = entity.x || 0, y = entity.y || 0;
        const fontPx = radoFontPx(entity.fontSize, 16);
        const text = document.createElementNS(ns, 'text');
        text.textContent = entity.text || '';
        text.setAttribute('x', String(x));
        text.setAttribute('y', String(y + radoTextBaselineShift(fontPx)));
        text.setAttribute('fill', entity.color || '#666');
        text.setAttribute('font-size', fontPx + 'px');
        text.setAttribute('font-family', 'Arial, sans-serif');
        if (entity.fontWeight) {
            text.setAttribute('font-weight', entity.fontWeight);
        }
        if (entity.rotation) {
            // поворот вокруг точки блока (x, y), смещение по вертикали применяется внутри повёрнутого блока
            text.setAttribute('transform', 'rotate(' + entity.rotation + ', ' + x + ', ' + y + ')');
        }
        
        parent.appendChild(text);
    } catch(e) {
        console.warn('Ошибка textBlock:', e);
    }
}

function downloadRado() {
    downloadCurrentResult('rado-result.svg');
}

function clearRado() {
    radoJsonData = null;
    radoJsonLoaded = false;
    radoFileName = '';
    
    document.getElementById('rado-file').value = '';
    const dropzone = document.getElementById('rado-dropzone');
    dropzone.classList.remove('active');
    dropzone.querySelector('p').textContent = 'Загрузите JSON';
    document.getElementById('rado-file-name').style.display = 'none';
    document.getElementById('rado-download').style.display = 'none';
    clearResult();
    setStatus('Ожидание загрузки файла');
}

// Инициализация
document.addEventListener('DOMContentLoaded', initRado);
