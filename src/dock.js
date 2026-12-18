// Takes: things that sit right above the input field.
// The note sheet for the next take, and a small bar for "shoot a new take?" and "add a note?".

import { debounce, h, icon } from './dom.js';
import { tr } from './i18n.js';

let el = null;
let mode = null; // 'sheet' | 'bar' | null
let barTimer = null;
let returnFocus = null;
let onCloseCb = null;

function ensure() {
    if (el?.isConnected) return el;
    el = h('div', { id: 'tk-dock', hidden: true });
    // Keys pressed here are not for the chat: SillyTavern listens on the whole page, where the right arrow
    // swipes, Ctrl+Enter regenerates the reply (dropping its takes) and Escape stops a generation.
    el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        if (e.key !== 'Tab') e.stopPropagation();
    });
    document.body.append(el);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    return el;
}

/** Measured from the top: SillyTavern puts a transform on <html>, which breaks `bottom` for fixed elements. */
export function place() {
    if (!el || el.hidden) return;
    const form = document.getElementById('send_form') || document.getElementById('form_sheld');
    const r = form?.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0) {
        el.style.setProperty('--tk-top', `${Math.max(64, r.top - 8)}px`);
        el.style.setProperty('--tk-left', `${r.left}px`);
        el.style.setProperty('--tk-width', `${r.width}px`);
    } else {
        el.style.setProperty('--tk-top', `${window.innerHeight - 96}px`);
        el.style.removeProperty('--tk-left');
        el.style.removeProperty('--tk-width');
    }
}

export function isOpen(which = null) {
    return Boolean(el && !el.hidden && (!which || mode === which));
}

export function close() {
    if (!el || el.hidden) return;
    clearTimeout(barTimer);
    el.hidden = true;
    el.replaceChildren();
    el.removeAttribute('data-mode');
    const back = returnFocus;
    const cb = onCloseCb;
    mode = null;
    returnFocus = null;
    onCloseCb = null;
    if (back?.isConnected && document.activeElement?.closest?.('#tk-dock') == null) back.focus?.({ preventScroll: true });
    cb?.();
}

function show(kind, node) {
    ensure();
    clearTimeout(barTimer);
    if (!el.hidden) {
        onCloseCb = null;
    }
    mode = kind;
    el.dataset.mode = kind;
    el.replaceChildren(node);
    el.hidden = false;
    place();
}

/* ---------- small bar ---------- */

/**
 * @param {{text: string, actions: {label: string, icon?: string, primary?: boolean, fn: () => void}[], hideAfter?: number, focus?: boolean}} o
 *   focus: the bar answers a key press, so the main button takes the focus
 */
export function bar(o) {
    if (isOpen('sheet')) return;
    const node = h('div', { class: 'tk-bar-pill', role: 'status' },
        h('span', { class: 'tk-bar-pill__mark', 'aria-hidden': 'true' }, icon('fa-film')),
        h('span', { class: 'tk-bar-pill__text' }, o.text),
        h('div', { class: 'tk-bar-pill__acts' }, o.actions.map(a => h('button', {
            type: 'button',
            class: `tk-btn${a.primary ? ' tk-btn--primary' : ''}${a.quiet ? ' tk-btn--quiet' : ''}`,
            'aria-label': a.aria || null,
            title: a.aria || null,
            onclick: () => { close(); a.fn?.(); },
        }, a.icon ? icon(a.icon) : null, a.label ? h('span', {}, a.label) : null))));
    if (o.focus && !isOpen()) returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    show('bar', node);
    if (o.focus) node.querySelector('.tk-btn--primary')?.focus({ preventScroll: true });
    if (o.hideAfter) barTimer = setTimeout(() => { if (mode === 'bar') close(); }, o.hideAfter);
}

/* ---------- the note sheet ---------- */

/**
 * @param {object} o
 * @param {string} o.charName
 * @param {{id:string,label:string,group:'fix'|'want'|'mine'}[]} o.chips
 * @param {string[]} o.top chip ids this card uses most
 * @param {boolean} o.rejected default for "show the rejected takes"
 * @param {boolean} o.hasRejected whether there is anything to show
 * @param {(state) => Promise<number>} o.cost tokens the note will add
 * @param {() => boolean} o.canGo asked before closing: on false the sheet stays with everything picked
 * @param {(state) => void} o.onGo
 */
export function sheet(o) {
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const state = { chips: new Set(), free: '', rejected: Boolean(o.rejected && o.hasRejected) };
    const titleId = 'tk-sheet-title';

    const chipBtns = new Map();
    const chipBtn = (c) => {
        const b = h('button', {
            type: 'button',
            class: 'tk-chip',
            'aria-pressed': 'false',
            dataset: { chip: c.id },
            onclick: () => toggle(c.id),
        }, h('span', { class: 'tk-chip__tick', 'aria-hidden': 'true' }, icon('fa-check')), h('span', {}, c.label));
        if (!chipBtns.has(c.id)) chipBtns.set(c.id, []);
        chipBtns.get(c.id).push(b);
        return b;
    };
    const toggle = (id) => {
        state.chips.has(id) ? state.chips.delete(id) : state.chips.add(id);
        for (const b of chipBtns.get(id) || []) b.setAttribute('aria-pressed', String(state.chips.has(id)));
        refresh();
    };

    const group = (key, list, extra = '') => list.length ? h('div', { class: `tk-chipgroup ${extra}`.trim(), role: 'group', 'aria-label': key },
        h('span', { class: 'tk-chipgroup__label' }, key),
        h('div', { class: 'tk-chips' }, list.map(chipBtn))) : null;

    const byId = new Map(o.chips.map(c => [c.id, c]));
    const top = o.top.map(id => byId.get(id)).filter(Boolean);

    const free = h('textarea', {
        id: 'tk-free', class: 'tk-free', rows: '2', maxlength: '1000', placeholder: tr('nFreePh'),
    });
    free.addEventListener('input', () => { state.free = free.value; refresh(); });

    const cost = h('span', { class: 'tk-cost', 'aria-live': 'polite' });
    const rejected = h('input', { type: 'checkbox', class: 'tk-switch__input', checked: state.rejected, disabled: !o.hasRejected || null });
    rejected.addEventListener('change', () => { state.rejected = rejected.checked; refresh(); });

    const go = h('button', { type: 'button', class: 'tk-btn tk-btn--primary tk-go', onclick: () => fire() },
        icon('fa-clapperboard'), h('span', {}, tr('nGo')));

    // tabindex: a click on an empty spot keeps the focus here, not on the page behind.
    const node = h('section', { class: 'tk-sheet-card', tabindex: '-1', role: 'dialog', 'aria-labelledby': titleId },
        h('header', { class: 'tk-sheet-card__head' },
            h('div', {},
                h('h3', { id: titleId, class: 'tk-sheet-card__title' }, icon('fa-clapperboard'), ' ', tr('nTitle')),
                h('p', { class: 'tk-sheet-card__sub' }, tr('nSub'))),
            h('button', { type: 'button', class: 'tk-iconbtn', 'aria-label': tr('nCancel'), title: tr('nCancel'), onclick: () => close() }, icon('fa-xmark'))),
        h('div', { class: 'tk-sheet-card__scroll' },
            top.length ? group(tr('gTop', o.charName || '…'), top, 'is-top') : null,
            group(tr('gFix'), o.chips.filter(c => c.group === 'fix')),
            group(tr('gWant'), o.chips.filter(c => c.group === 'want')),
            group(tr('gMine'), o.chips.filter(c => c.group === 'mine')),
            h('label', { class: 'tk-chipgroup__label', for: 'tk-free' }, tr('nFree')),
            free),
        h('footer', { class: 'tk-sheet-card__foot' },
            h('label', { class: 'tk-switch' }, rejected, h('span', { class: 'tk-switch__track', 'aria-hidden': 'true' }), h('span', {}, tr('nRejected'))),
            cost,
            h('div', { class: 'tk-sheet-card__acts' },
                h('button', { type: 'button', class: 'tk-btn tk-btn--quiet', onclick: () => close() }, tr('nCancel')),
                go)));

    node.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.repeat && (e.ctrlKey || e.metaKey)) { e.preventDefault(); fire(); }
    });

    let costSeq = 0;
    const refresh = debounce(async () => {
        const seq = ++costSeq;
        try {
            const t = await o.cost(snapshot());
            if (seq !== costSeq) return;
            cost.textContent = t > 0 ? tr('nCost', t) : tr('nCostNone');
        } catch {
            cost.textContent = '';
        }
    }, 250);

    const snapshot = () => ({ chips: [...state.chips], free: state.free.trim(), rejected: state.rejected });

    function fire() {
        if (o.canGo && !o.canGo()) return;
        const s = snapshot();
        close();
        o.onGo(s);
    }

    show('sheet', node);
    refresh();
    requestAnimationFrame(() => (node.querySelector('.tk-chip') || free).focus({ preventScroll: true }));
}
