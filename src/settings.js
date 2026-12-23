// Takes: the panel in the Extensions drawer.

import { CHIPS } from './core.js';
import { h, icon, markerLoop } from './dom.js';
import { tr } from './i18n.js';

/**
 * @param {HTMLElement} container
 * @param {{ settings: object, save: () => void }} o
 */
export function renderSettings(container, { settings: s, save }) {
    const body = h('div', { class: `tk-body${s.enabled ? '' : ' is-off'}` });

    const sw = (key, onChange) => {
        const input = h('input', { type: 'checkbox', class: 'tk-toggle', checked: Boolean(s[key]) });
        input.addEventListener('change', () => { s[key] = input.checked; save(); onChange?.(input.checked); });
        return input;
    };

    const row = (key, label, hint, ic, onChange) => h('label', { class: 'tk-row' },
        h('span', { class: 'tk-row__icon', 'aria-hidden': 'true' }, icon(ic)),
        h('span', { class: 'tk-row__text' },
            h('span', { class: 'tk-row__label' }, label),
            hint ? h('span', { class: 'tk-row__hint' }, hint) : null),
        sw(key, onChange));

    // max = Infinity: no ceiling, the field takes any number.
    const num = (key, min, max, label, hint, extra) => {
        const id = `tk-num-${key}`;
        const input = h('input', { id, type: 'number', class: 'text_pole tk-num', min, max: Number.isFinite(max) ? max : null, step: '1', inputmode: 'numeric', value: s[key] });
        input.addEventListener('change', () => {
            // An emptied field keeps what was there, not the minimum.
            const v = input.value.trim() === '' ? NaN : Math.round(Number(input.value));
            s[key] = Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : s[key];
            input.value = s[key];
            save();
        });
        return h('div', { class: 'tk-numrow' },
            h('label', { for: id, class: 'tk-numrow__label' }, label, hint ? h('span', { class: 'tk-row__hint' }, hint) : null),
            extra ? extra(input) : input);
    };

    // "Whole": the model sees every rejected take in full, and the number waits greyed out until it's off.
    // The same pill as a note button in the sheet: a tick slides in when it's on.
    const wholeSwitch = (input) => {
        const pill = h('button', { type: 'button', class: 'tk-chip tk-whole' },
            h('span', { class: 'tk-chip__tick', 'aria-hidden': 'true' }, icon('fa-check')),
            h('span', {}, tr('sQuoteWhole')));
        const sync = () => {
            pill.setAttribute('aria-pressed', String(Boolean(s.quoteWhole)));
            input.disabled = Boolean(s.quoteWhole);
        };
        pill.addEventListener('click', () => { s.quoteWhole = !s.quoteWhole; sync(); save(); });
        sync();
        return h('div', { class: 'tk-numrow__ctl' }, input, pill);
    };

    /* hero */
    const hero = h('header', { class: 'tk-hero' },
        h('div', { class: 'tk-hero__mark', 'aria-hidden': 'true' },
            h('span', { class: 'tk-hero__digits' }, '01'),
            markerLoop()),
        h('p', { class: 'tk-hero__tagline' }, tr('tagline')),
        h('label', { class: 'tk-hero__switch' },
            h('span', { class: 'sr-only' }, tr('enable')),
            sw('enabled', (on) => body.classList.toggle('is-off', !on))));
    body.append(hero);

    /* note */
    const quoteBox = h('div', { class: 'tk-sub', hidden: !s.noRepeat || null },
        num('quoteTakes', 1, 5, tr('sQuoteNum')),
        num('quoteTokens', 1, Infinity, tr('sQuoteLen'), tr('sQuoteWholeHint'), wholeSwitch));
    body.append(h('section', { class: 'tk-section' },
        h('h4', {}, tr('sNote')),
        row('noRepeat', tr('sNoRepeat'), tr('sNoRepeatHint'), 'fa-clone', (on) => { quoteBox.hidden = !on; }),
        quoteBox,
        row('always', tr('sAlways'), tr('sAlwaysHint'), 'fa-shuffle'),
        row('nonce', tr('sNonce'), tr('sNonceHint'), 'fa-fingerprint')));

    /* my notes */
    const list = h('div', { class: 'tk-mine' });
    const drawMine = () => {
        list.replaceChildren();
        if (!s.custom.length) list.append(h('p', { class: 'tk-row__hint' }, tr('sMineEmpty')));
        s.custom.forEach((c, k) => {
            const label = h('input', { type: 'text', class: 'text_pole', value: c.label, 'aria-label': tr('sMineLabel'), placeholder: tr('sMineLabel') });
            const text = h('textarea', { class: 'text_pole', rows: '2', 'aria-label': tr('sMineText'), placeholder: tr('sMineText') });
            text.value = c.text;
            // Half-filled notes are kept here so they can be finished; the sheet only shows complete ones.
            const commit = () => {
                c.label = label.value;
                c.text = text.value;
                save();
            };
            label.addEventListener('change', commit);
            text.addEventListener('change', commit);
            list.append(h('div', { class: 'tk-mine__item' },
                h('div', { class: 'tk-mine__fields' }, label, text),
                h('button', {
                    type: 'button', class: 'tk-iconbtn', title: tr('sMineDel'), 'aria-label': tr('sMineDel'),
                    onclick: () => { s.custom.splice(k, 1); save(); drawMine(); },
                }, icon('fa-trash-can'))));
        });
    };
    drawMine();
    body.append(h('section', { class: 'tk-section' },
        h('h4', {}, tr('sMine')),
        h('p', { class: 'tk-row__hint' }, tr('sMineHint')),
        list,
        h('button', {
            type: 'button', class: 'tk-btn',
            onclick: () => {
                s.custom.push({ id: newChipId(s.custom), label: '', text: '' });
                drawMine();
                list.querySelector('.tk-mine__item:last-child input')?.focus();
            },
        }, icon('fa-plus'), h('span', {}, tr('sMineAdd')))));

    /* hints and guard */
    const guardId = 'tk-guard';
    const guard = h('select', { id: guardId, class: 'text_pole tk-select' },
        [['gesture', 'gGesture'], ['always', 'gAlways'], ['off', 'gOff']].map(([v, k]) => h('option', { value: v, selected: s.guard === v || null }, tr(k))));
    guard.addEventListener('change', () => { s.guard = guard.value; save(); });
    body.append(h('section', { class: 'tk-section' },
        h('h4', {}, tr('sHints')),
        num('offerAfter', 0, 9, `${tr('sOffer')} N ${tr('sOfferTail')}`, tr('sOfferOff')),
        h('div', { class: 'tk-numrow' },
            h('label', { for: guardId, class: 'tk-numrow__label' }, tr('sGuard'), h('span', { class: 'tk-row__hint' }, tr('sGuardHint'))),
            guard)));

    const root = h('div', { class: 'tk-panel' });
    root.innerHTML = `
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b><i class="fa-solid fa-film tk-headicon" aria-hidden="true"></i> ${escapeHtml(tr('title'))}</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content"></div>
    </div>`;
    root.querySelector('.inline-drawer-content').append(body);
    container.append(root);
    return root;
}

/** A stable id, so "often for this card" keeps counting the same button. */
function newChipId(list) {
    const taken = new Set([...list.map(c => c.id), ...CHIPS.map(c => c.id)]);
    let id;
    do id = 'c' + Math.random().toString(36).slice(2, 9); while (taken.has(id));
    return id;
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[ch]));
}
