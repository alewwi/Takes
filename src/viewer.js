// Takes: the window with all takes of one message.
// Contact sheet (read, circle, annotate), Compare (word diff) and Splice (build a take from paragraphs).

import { CHIPS, countWords, diffWords, excerpt, getMeta, joinPieces, previewOf, proseOf, readableRuns, similarity, splitParagraphs } from './core.js';
import { autosize, debounce, frameNo, h, icon, markerLoop } from './dom.js';
import { takesCount, tr } from './i18n.js';

const CLAMP_CHARS = 520;
const EQ_KEEP = 6;

/**
 * @param {object} api see index.js
 * @param {number} mesId
 * @param {{tab?: 'sheet'|'compare'|'splice', compareWith?: number}} [opts]
 */
export async function openViewer(api, mesId, opts = {}) {
    const c = api.ctx();
    const msg = api.msg(mesId);
    if (!msg || msg.is_user) return;
    if (!Array.isArray(msg.swipes) || !msg.swipes.length) { api.toast('info', tr('pickTwo')); return; }

    const cur = () => Number(msg.swipe_id ?? 0);
    const n = () => msg.swipes.length;
    const alive = () => api.msg(mesId) === msg;

    const st = {
        tab: opts.tab || 'sheet',
        starredOnly: false,
        expanded: new Set(),
        // Compare the take in chat (B) with the one before it, or the next one for the first take.
        a: cur() > 0 ? cur() - 1 : Math.min(1, n() - 1),
        b: cur(),
        diffOnly: false,
        openRuns: new Set(),
        src: cur(),
        reel: [],
        edited: null,
    };

    // Parsing a take is cheap but not free on 30k-character replies full of markup: done once per text.
    const infoCache = new Map();
    // What the chat shows for a take. Some extensions (extra blocks, chat translation) keep a display copy
    // in extra.display_text, and SillyTavern draws that instead of the text. Notes, compare and splice
    // still work on the text itself: it is what the model wrote and what a new take is made of.
    const shownOf = (i, text) => {
        const extra = i === cur() ? msg.extra : msg.swipe_info?.[i]?.extra;
        const d = extra?.display_text;
        return typeof d === 'string' && d.trim() ? d : text;
    };
    const infoOf = (i) => {
        const text = String(msg.swipes[i] ?? '');
        const shown = shownOf(i, text);
        let it = infoCache.get(i);
        if (!it || it.text !== text || it.shown !== shown) {
            const prose = proseOf(text);
            it = { text, shown, prose, words: countWords(prose), preview: previewOf(shown) };
            infoCache.set(i, it);
        }
        return it;
    };
    const diffCache = new Map();

    let popup = null;
    const root = h('div', { class: 'tk-viewer' });
    // SillyTavern's page-wide keys must not reach the chat from here: Ctrl+Enter would regenerate the reply.
    root.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || (e.key === 'Enter' && (e.ctrlKey || e.altKey || e.metaKey))) e.stopPropagation();
    });
    const body = h('div', { class: 'tk-viewer__body' });

    const gone = () => {
        api.toast('warning', tr('eGone'));
        popup?.completeCancelled?.();
    };

    /* ---------- header and tabs ---------- */

    const tabs = [
        ['sheet', 'tabSheet', 'fa-table-cells-large'],
        ['compare', 'tabCompare', 'fa-code-compare'],
        ['splice', 'tabSplice', 'fa-scissors'],
    ];
    const tabBtns = tabs.map(([id, key, ic]) => h('button', {
        type: 'button',
        role: 'tab',
        class: 'tk-tab',
        id: `tk-tab-${id}`,
        'aria-controls': 'tk-panel',
        dataset: { tab: id },
        onclick: () => setTab(id),
    }, icon(ic), h('span', {}, tr(key))));
    const tablist = h('div', { class: 'tk-tabs', role: 'tablist', 'aria-label': tr('vTitle') }, tabBtns);
    tablist.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const i = tabs.findIndex(t => t[0] === st.tab);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
            : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        setTab(tabs[next][0]);
        tabBtns[next].focus();
    });

    const sub = h('p', { class: 'tk-viewer__sub' });
    const head = h('header', { class: 'tk-viewer__head' },
        h('div', { class: 'tk-viewer__titles' },
            h('h3', { class: 'tk-viewer__title' }, icon('fa-film'), ' ', tr('vTitle')),
            sub),
        api.canNote(mesId) ? h('button', {
            type: 'button',
            class: 'tk-btn tk-btn--primary',
            onclick: () => { popup?.completeCancelled?.(); setTimeout(() => api.openNote(mesId), 60); },
        }, icon('fa-pen-nib'), h('span', {}, tr('newTake'))) : null,
    );

    root.append(head);
    if (!api.isLast(mesId)) root.append(h('p', { class: 'tk-note-old' }, icon('fa-clock-rotate-left'), ' ', tr('oldHint')));
    root.append(tablist, body);
    body.id = 'tk-panel';
    body.setAttribute('role', 'tabpanel');

    function setTab(id) {
        st.tab = id;
        render();
    }

    function render() {
        if (!alive()) return gone();
        sub.textContent = tr('vSub', msg.name || '', takesCount(n()));
        for (const b of tabBtns) {
            const on = b.dataset.tab === st.tab;
            b.setAttribute('aria-selected', String(on));
            b.tabIndex = on ? 0 : -1;
        }
        body.setAttribute('aria-labelledby', `tk-tab-${st.tab}`);
        body.replaceChildren(st.tab === 'compare' ? renderCompare() : st.tab === 'splice' ? renderSplice() : renderSheet());
    }

    /* ---------- contact sheet ---------- */

    // One saver per take: typing in one note must not cancel the pending save of another.
    const noteSavers = new Map();
    const saverFor = (i) => {
        if (!noteSavers.has(i)) {
            noteSavers.set(i, debounce((v) => {
                if (alive()) api.setMeta(mesId, i, { note: v.trim().slice(0, 500) });
            }, 500));
        }
        return noteSavers.get(i);
    };
    const flushNotes = () => { for (const s of noteSavers.values()) s.flush(); };

    function tagsFor(i) {
        const m = getMeta(msg, i);
        const out = [];
        if (i === cur()) out.push(h('span', { class: 'tk-tag tk-tag--live' }, icon('fa-caret-right'), tr('inChat')));
        if (m.made === 'note') {
            const labels = (m.chips || []).map(id => api.chipLabel(id)).filter(Boolean);
            if (m.free) labels.push(`«${m.free}»`);
            out.push(h('span', { class: 'tk-tag', title: labels.join(', ') || null }, icon('fa-pen-nib'), tr('madeNote')));
        }
        if (Array.isArray(m.from) && m.from.length) {
            out.push(h('span', { class: 'tk-tag' }, icon('fa-scissors'), tr('madeSplice', m.from.map(frameNo).join(', '))));
        }
        return out;
    }

    function numberButton(i, small = false) {
        const star = Boolean(getMeta(msg, i).star);
        const btn = h('button', {
            type: 'button',
            class: `tk-no${small ? ' tk-no--small' : ''}`,
            'aria-pressed': String(star),
            'aria-label': `${tr('take', i + 1)}. ${star ? tr('starOff') : tr('starOn')}`,
            title: star ? tr('starOff') : tr('starOn'),
            onclick: (e) => {
                e.stopPropagation();
                if (!alive()) return gone();
                const on = !getMeta(msg, i).star;
                api.setMeta(mesId, i, { star: on });
                btn.setAttribute('aria-pressed', String(on));
                btn.title = on ? tr('starOff') : tr('starOn');
                btn.setAttribute('aria-label', `${tr('take', i + 1)}. ${on ? tr('starOff') : tr('starOn')}`);
                btn.closest('.tk-frame')?.toggleAttribute('data-star', on);
                if (st.starredOnly && !on) render();
            },
        }, h('span', { class: 'tk-no__digits' }, frameNo(i)), markerLoop());
        return btn;
    }

    function renderSheet() {
        const wrap = h('div', { class: 'tk-sheet' });
        const starredOnly = h('label', { class: 'tk-check' },
            h('input', {
                type: 'checkbox',
                checked: st.starredOnly,
                onchange: (e) => { st.starredOnly = e.target.checked; render(); },
            }),
            h('span', {}, tr('onlyStarred')));
        wrap.append(h('div', { class: 'tk-bar' }, starredOnly));

        const grid = h('div', { class: 'tk-grid' });
        const order = [...msg.swipes.keys()];
        let shown = 0;
        for (const i of order) {
            const meta = getMeta(msg, i);
            if (st.starredOnly && !meta.star) continue;
            shown++;
            grid.append(frame(i, meta));
        }
        if (!shown) grid.append(h('p', { class: 'tk-empty' }, markerLoop(), h('span', {}, tr('noStarred'))));
        wrap.append(grid);
        return wrap;
    }

    function frame(i, meta) {
        const info = infoOf(i);
        const text = info.shown;
        const { preview } = info;
        const long = preview.cut || text.length > CLAMP_CHARS;
        const open = st.expanded.has(i);
        const isCur = i === cur();

        // Collapsed: only the opening of the story. Laying out a whole reply with its widgets takes a fifth
        // of a second each, so the full take is drawn only when asked for.
        const textEl = h('div', { class: `tk-frame__text mes_text${long && !open ? ' is-clamped' : ''}` });
        textEl.innerHTML = api.format(open || !preview.cut ? text : preview.text, mesId);
        // The same reply is in the chat too, so ids repeat: a <label for> would toggle the chat's copy.
        textEl.addEventListener('click', (e) => {
            const lab = e.target instanceof Element ? e.target.closest('label[for]') : null;
            if (!lab || !textEl.contains(lab) || !lab.htmlFor) return;
            const own = textEl.querySelector(`#${CSS.escape(lab.htmlFor)}`);
            if (own && own !== document.getElementById(lab.htmlFor)) {
                e.preventDefault();
                own.click();
            }
        });

        const note = h('textarea', {
            class: 'tk-frame__note',
            rows: '1',
            placeholder: tr('notePh'),
            'aria-label': tr('noteLabel', i + 1),
            maxlength: '500',
        });
        note.value = meta.note || '';
        note.addEventListener('input', () => { autosize(note); saverFor(i)(note.value); });
        note.addEventListener('blur', () => saverFor(i).flush());
        requestAnimationFrame(() => autosize(note));

        const acts = h('div', { class: 'tk-frame__acts' },
            long ? h('button', {
                type: 'button', class: 'tk-act', 'aria-expanded': String(open),
                onclick: () => { open ? st.expanded.delete(i) : st.expanded.add(i); render(); },
            }, icon(open ? 'fa-compress' : 'fa-expand'), h('span', {}, tr(open ? 'collapse' : preview.blocks ? 'expandBlocks' : 'expand'))) : null,
            !isCur ? h('button', {
                type: 'button', class: 'tk-act tk-act--main',
                onclick: async () => {
                    if (!alive()) return gone();
                    if (await api.showTake(mesId, i)) render();
                },
            }, icon('fa-eye'), h('span', {}, tr('show'))) : null,
            n() > 1 ? h('button', {
                type: 'button', class: 'tk-act',
                onclick: () => {
                    st.a = i === cur() ? (i === 0 ? 1 : i - 1) : cur();
                    st.b = i;
                    if (st.a === st.b) st.a = i === 0 ? 1 : 0;
                    st.openRuns.clear();
                    setTab('compare');
                },
            }, icon('fa-code-compare'), h('span', {}, tr('compare'))) : null,
            h('button', {
                type: 'button', class: 'tk-act',
                onclick: () => { st.src = i; setTab('splice'); },
            }, icon('fa-scissors'), h('span', {}, tr('toSplice'))),
            h('button', {
                type: 'button', class: 'tk-act',
                onclick: async (e) => {
                    const ok = await api.copy(info.text);
                    if (ok) flash(e.currentTarget, tr('copied'));
                },
            }, icon('fa-copy'), h('span', {}, tr('copy'))),
        );

        return h('article', {
            class: 'tk-frame',
            'data-current': isCur || null,
            'data-star': meta.star || null,
            'aria-label': tr('take', i + 1),
        },
        h('header', { class: 'tk-frame__band' },
            numberButton(i),
            h('div', { class: 'tk-frame__tags' }, tagsFor(i)),
            h('span', { class: 'tk-frame__words' }, tr('words', info.words))),
        textEl,
        note,
        acts);
    }

    function flash(btn, text) {
        const label = btn.querySelector('span');
        if (!label) return;
        const was = label.textContent;
        label.textContent = text;
        btn.classList.add('is-done');
        setTimeout(() => { label.textContent = was; btn.classList.remove('is-done'); }, 1400);
    }

    /* ---------- compare ---------- */

    function pickRow(which) {
        const sel = which === 'a' ? st.a : st.b;
        const other = which === 'a' ? st.b : st.a;
        return h('div', { class: 'tk-pick', role: 'group', 'aria-label': tr(which === 'a' ? 'compareA' : 'compareB') },
            h('span', { class: `tk-pick__label tk-pick__label--${which}` }, which.toUpperCase()),
            h('div', { class: 'tk-pills' }, [...msg.swipes.keys()].map(i => h('button', {
                type: 'button',
                class: 'tk-pill',
                'aria-pressed': String(i === sel),
                disabled: i === other || null,
                'data-star': getMeta(msg, i).star || null,
                title: tr('take', i + 1),
                onclick: () => { st[which] = i; st.openRuns.clear(); render(); },
            }, frameNo(i)))));
    }

    function venn(pct) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 72 36');
        svg.setAttribute('class', 'tk-venn');
        svg.setAttribute('aria-hidden', 'true');
        const r = 15;
        const d = 2 * r * (1 - pct / 100);
        for (const [cls, cx] of [['a', 36 - d / 2], ['b', 36 + d / 2]]) {
            const circle = document.createElementNS(ns, 'circle');
            circle.setAttribute('class', `tk-venn__${cls}`);
            circle.setAttribute('r', String(r));
            circle.setAttribute('cy', '18');
            circle.setAttribute('cx', '36');
            circle.style.setProperty('--cx', `${cx}px`);
            svg.append(circle);
        }
        return svg;
    }

    function renderCompare() {
        const wrap = h('div', { class: 'tk-cmp' });
        if (n() < 2) {
            wrap.append(h('p', { class: 'tk-empty' }, tr('pickTwo')));
            return wrap;
        }
        st.a = Math.min(st.a, n() - 1);
        st.b = Math.min(st.b, n() - 1);
        if (st.a === st.b) st.b = st.a === 0 ? 1 : 0;

        // The story is compared, not the markup: two takes with the same status blocks and styles
        // would otherwise look alike, and a changed CSS rule would bury the changed sentences.
        const A = infoOf(st.a), B = infoOf(st.b);
        const key = `${st.a}:${st.b}`;
        let cached = diffCache.get(key);
        if (!cached || cached.a !== A.prose || cached.b !== B.prose) {
            const raw = diffWords(A.prose, B.prose);
            cached = { a: A.prose, b: B.prose, pct: similarity(raw), runs: readableRuns(raw) };
            diffCache.set(key, cached);
        }
        const { pct, runs } = cached;
        const same = runs.every(r => r.op === 'eq');
        const markup = A.preview.blocks > 0 || B.preview.blocks > 0;

        const swapBtn = h('button', {
            type: 'button', class: 'tk-iconbtn', title: tr('swap'), 'aria-label': tr('swap'),
            onclick: () => { [st.a, st.b] = [st.b, st.a]; st.openRuns.clear(); render(); },
        }, icon('fa-right-left', 'fa-rotate-90'));

        wrap.append(h('div', { class: 'tk-cmp__picks' }, pickRow('a'), swapBtn, pickRow('b')));

        const stat = h('div', { class: 'tk-cmp__stat' },
            venn(pct),
            h('div', { class: 'tk-cmp__nums' },
                h('strong', {}, tr('shared', pct)),
                h('span', { class: 'tk-legend' },
                    h('span', { class: 'tk-legend__del' }, tr('onlyA')),
                    h('span', { class: 'tk-legend__add' }, tr('onlyB')))),
            h('label', { class: 'tk-check tk-cmp__only' },
                h('input', { type: 'checkbox', checked: st.diffOnly, onchange: (e) => { st.diffOnly = e.target.checked; render(); } }),
                h('span', {}, tr('diffOnly'))),
        );
        wrap.append(stat);
        if (markup) wrap.append(h('p', { class: 'tk-hint tk-cmp__prose' }, icon('fa-shapes'), ' ', tr('cmpProse')));

        const text = h('div', { class: 'tk-cmp__text', 'aria-live': 'polite' });
        if (same) {
            text.append(h('p', { class: 'tk-empty' }, tr('same')));
        } else {
            runs.forEach((r, k) => text.append(runEl(r, k)));
        }
        wrap.append(text);
        return wrap;
    }

    function runEl(r, k) {
        if (r.op === 'del') return h('del', { class: 'tk-del' }, r.text);
        if (r.op === 'add') return h('ins', { class: 'tk-add' }, r.text);
        if (!st.diffOnly || st.openRuns.has(k)) return h('span', {}, r.text);
        const words = r.text.match(/\S+\s*/g) || [];
        if (words.length <= EQ_KEEP * 2 + 2) return h('span', {}, r.text);
        const lead = r.text.match(/^\s*/)[0];
        const hidden = words.length - EQ_KEEP * 2;
        return h('span', {},
            lead + words.slice(0, EQ_KEEP).join(''),
            h('button', {
                type: 'button', class: 'tk-gap',
                onclick: () => { st.openRuns.add(k); render(); },
            }, `⋯ ${tr('words', hidden)}`),
            ' ' + words.slice(-EQ_KEEP).join(''));
    }

    /* ---------- splice ---------- */

    const piecesOf = (i) => {
        const it = infoOf(i);
        if (!it.split) {
            it.split = splitParagraphs(it.text);
            for (const p of it.split.pieces) if (p.kind === 'block') p.gist = excerpt(proseOf(p.text), 90);
        }
        return it.split;
    };
    const sepOf = (i) => piecesOf(i).sep;
    const reelSep = () => (st.reel.some(p => sepOf(p.take) === '\n\n') ? '\n\n' : '\n');
    const reelText = () => joinPieces(st.reel.map(p => p.text), reelSep());
    const inReel = (take, idx) => st.reel.findIndex(p => p.take === take && p.idx === idx);

    /** A paragraph as its text; a markup block as a short label, never as raw HTML or CSS. */
    function pieceBody(p, cls) {
        if (p.kind !== 'block') return h('span', { class: cls }, p.text.replace(/<!--[\s\S]*?-->\s*/g, ''));
        const tag = p.tag === 'code' ? '```' : p.tag === 'comment' ? '<!-- -->' : p.tag.startsWith('[') ? p.tag : `<${p.tag}>`;
        return h('span', { class: `${cls} tk-piece--block`, title: tr('block') },
            h('span', { class: 'tk-piece__tag' }, icon('fa-shapes'), h('code', {}, tag)),
            h('span', { class: 'tk-piece__gist' }, p.gist || tr('blockEmpty')));
    }

    function renderSplice() {
        const wrap = h('div', { class: 'tk-spl' });
        st.src = Math.min(st.src, n() - 1);
        wrap.append(h('p', { class: 'tk-hint' }, tr('spliceHint')));

        wrap.append(h('div', { class: 'tk-pills tk-spl__takes', role: 'group', 'aria-label': tr('tabSplice') },
            [...msg.swipes.keys()].map(i => h('button', {
                type: 'button', class: 'tk-pill',
                'aria-pressed': String(i === st.src),
                'data-star': getMeta(msg, i).star || null,
                'data-used': st.reel.some(p => p.take === i) || null,
                title: tr('take', i + 1),
                onclick: () => { st.src = i; render(); },
            }, frameNo(i)))));

        const { pieces } = piecesOf(st.src);
        const src = h('ol', { class: 'tk-paras' });
        pieces.forEach((piece, idx) => {
            const at = inReel(st.src, idx);
            src.append(h('li', {}, h('button', {
                type: 'button',
                class: 'tk-para',
                'data-kind': piece.kind,
                'aria-pressed': String(at >= 0),
                onclick: () => {
                    const j = inReel(st.src, idx);
                    if (j >= 0) st.reel.splice(j, 1);
                    else st.reel.push({ take: st.src, idx, ...piece });
                    st.edited = null;
                    render();
                },
            }, pieceBody(piece, 'tk-para__text'),
            h('span', { class: 'tk-para__state' }, icon(at >= 0 ? 'fa-check' : 'fa-plus'), at >= 0 ? h('span', {}, tr('added')) : null))));
        });
        wrap.append(src);

        const joined = reelText();
        wrap.append(h('div', { class: 'tk-reel__head' },
            h('h4', {}, icon('fa-film'), ' ', tr('reel')),
            st.reel.length ? h('span', { class: 'tk-reel__count' }, tr('pieces', st.reel.length, countWords(proseOf(st.edited ?? joined)))) : null));

        const reel = h('ol', { class: 'tk-reel' });
        if (!st.reel.length) reel.append(h('li', { class: 'tk-reel__empty' }, tr('reelEmpty')));
        st.reel.forEach((p, k) => {
            const move = (d) => {
                const t = k + d;
                if (t < 0 || t >= st.reel.length) return;
                [st.reel[k], st.reel[t]] = [st.reel[t], st.reel[k]];
                st.edited = null;
                render();
                body.querySelectorAll('.tk-reel__item')[t]?.querySelector(`[data-move="${d}"]`)?.focus();
            };
            reel.append(h('li', { class: 'tk-reel__item' },
                h('span', { class: 'tk-reel__from', title: tr('take', p.take + 1) }, frameNo(p.take)),
                pieceBody(p, 'tk-reel__text'),
                h('div', { class: 'tk-reel__acts' },
                    h('button', { type: 'button', class: 'tk-iconbtn', 'data-move': '-1', title: tr('up'), 'aria-label': tr('up'), disabled: k === 0 || null, onclick: () => move(-1) }, icon('fa-arrow-up')),
                    h('button', { type: 'button', class: 'tk-iconbtn', 'data-move': '1', title: tr('down'), 'aria-label': tr('down'), disabled: k === st.reel.length - 1 || null, onclick: () => move(1) }, icon('fa-arrow-down')),
                    h('button', { type: 'button', class: 'tk-iconbtn', title: tr('remove'), 'aria-label': tr('remove'), onclick: () => { st.reel.splice(k, 1); st.edited = null; render(); } }, icon('fa-xmark')))));
        });
        wrap.append(reel);

        if (st.reel.length) {
            const ta = h('textarea', { class: 'tk-spl__ta', 'aria-label': tr('edit') });
            ta.value = st.edited ?? joined;
            ta.addEventListener('input', () => { st.edited = ta.value; autosize(ta); });
            const det = h('details', { class: 'tk-spl__edit', open: st.edited !== null || null },
                h('summary', {}, icon('fa-pen'), ' ', tr('edit')), ta);
            det.addEventListener('toggle', () => { if (det.open) requestAnimationFrame(() => autosize(ta)); });
            wrap.append(det);
        }

        const save = h('button', {
            type: 'button',
            class: 'tk-btn tk-btn--primary tk-spl__save',
            disabled: !st.reel.length || null,
            onclick: async () => {
                if (!alive()) return gone();
                const text = (st.edited ?? reelText()).trim();
                if (!text) return;
                save.disabled = true;
                const from = [...new Set(st.reel.map(p => p.take))].sort((x, y) => x - y);
                const idx = await api.addTake(mesId, text, { from, made: 'splice' });
                if (idx === null || idx === undefined) { save.disabled = false; return; }
                api.toast('success', tr('saved', frameNo(idx)));
                st.reel = [];
                st.edited = null;
                st.tab = 'sheet';
                render();
                body.querySelectorAll('.tk-frame')[idx]?.scrollIntoView({ block: 'nearest' });
            },
        }, icon('fa-floppy-disk'), h('span', {}, tr('saveSplice')));
        wrap.append(save);
        return wrap;
    }

    /* ---------- open ---------- */

    render();
    popup = new c.Popup(root, c.POPUP_TYPE.TEXT, '', {
        okButton: tr('dismiss'),
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        leftAlign: true,
        onClose: flushNotes,
    });
    popup.dlg?.classList.add('tk-popup');
    await popup.show();
}

/** Readable label of a built-in or custom chip. */
export function chipLabelOf(id, custom) {
    if (CHIPS.some(c => c.id === id)) return tr(`c_${id}`);
    return custom.find(c => c.id === id)?.label || '';
}
