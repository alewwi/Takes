// Takes: tiny DOM helpers.

/** h('button', { class: 'x', onclick }, 'text', child) */
export function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'html') el.innerHTML = v;
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
    }
    append(el, kids);
    return el;
}

function append(el, kids) {
    for (const k of kids.flat(Infinity)) {
        if (k === null || k === undefined || k === false) continue;
        el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
}

/** Font Awesome icon, hidden from screen readers. */
export const icon = (name, extra = '') => h('i', { class: `fa-solid ${name} ${extra}`.trim(), 'aria-hidden': 'true' });

/** Two-digit frame number, like the edge print on film. */
export const frameNo = (i) => String(i + 1).padStart(2, '0');

/** Hand-drawn grease-pencil loop drawn around a take number when it is circled. */
export function markerLoop() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 60 40');
    svg.setAttribute('class', 'tk-loop');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    // One stroke that overshoots its start, as a real pencil does.
    path.setAttribute('d', 'M38 5C24 2 6 8 4.5 20 3 32 22 37.5 37 35.5 51 33.5 57.5 25 55.5 16 53.5 7.5 42 3.5 30 4.5 24 5 19 6.5 15 9');
    path.setAttribute('pathLength', '100');
    svg.append(path);
    return svg;
}

export function autosize(ta) {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight + 2, 320)}px`;
}

export function debounce(fn, ms) {
    let t = null;
    let last = [];
    const d = (...a) => { last = a; clearTimeout(t); t = setTimeout(() => { t = null; fn(...last); }, ms); };
    // Runs a pending call now, with the arguments it was waiting with.
    d.flush = () => { if (t) { clearTimeout(t); t = null; fn(...last); } };
    return d;
}

export const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
