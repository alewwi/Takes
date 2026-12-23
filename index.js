// == SillyTavern extension: Takes (Дубли) ==
// Swipe with a note for the model, compare takes word by word, circle the best ones and splice
// a new take out of paragraphs from several. Never sends a request of its own: the note rides
// along with the swipe the user asked for, and only with that one.

import { CHIPS, META_KEY, blindRun, buildNote, cutToTokens, normalizeCustomChips, offerReached, proseOf, randomNonce, renumberFrom, setMeta, topChips } from './src/core.js';
import * as dock from './src/dock.js';
import { setLanguage, tr } from './src/i18n.js';
import { renderSettings } from './src/settings.js';
import { chipLabelOf, openViewer } from './src/viewer.js';

const KEY = 'Takes';
const PROMPT_KEY = 'takes_note';
// Only a safety net: the note is dropped anyway once its swipe has finished (see shootTake).
const PENDING_TTL = 120000;

const DEFAULTS = Object.freeze({
    enabled: true,
    noRepeat: true,
    quoteTakes: 2,
    quoteTokens: 80,
    quoteWhole: false,
    always: false,
    nonce: false,
    custom: [],
    offerAfter: 2,
    guard: 'gesture',
    chipStats: {},
});

const ctx = () => SillyTavern.getContext();

function getSettings() {
    const all = ctx().extensionSettings;
    if (!all[KEY] || typeof all[KEY] !== 'object') all[KEY] = {};
    const s = all[KEY];
    // 1.0.2 and older counted the quotes in characters; about three of them make a token.
    if ('quoteChars' in s) {
        const chars = Number(s.quoteChars);
        if (s.quoteTokens === undefined && Number.isFinite(chars) && chars > 0) s.quoteTokens = Math.max(1, Math.round(chars / 3));
        delete s.quoteChars;
    }
    for (const [k, v] of Object.entries(DEFAULTS)) {
        const wrong = Array.isArray(v) ? !Array.isArray(s[k])
            : v && typeof v === 'object' ? (!s[k] || typeof s[k] !== 'object' || Array.isArray(s[k]))
                : typeof s[k] !== typeof v;
        if (s[k] === undefined || wrong) s[k] = structuredClone(v);
    }
    // Half-filled notes are fine, anything else in the list would break the settings panel.
    if (s.custom.some(c => !c || typeof c !== 'object')) s.custom = s.custom.filter(c => c && typeof c === 'object');
    if (!['gesture', 'always', 'off'].includes(s.guard)) s.guard = DEFAULTS.guard;
    s.quoteTakes = clamp(s.quoteTakes, 1, 5, DEFAULTS.quoteTakes);
    // No ceiling: the player decides how much the model sees ("whole" is its own switch).
    s.quoteTokens = clamp(s.quoteTokens, 1, Infinity, DEFAULTS.quoteTokens);
    s.offerAfter = clamp(s.offerAfter, 0, 9, DEFAULTS.offerAfter);
    return s;
}

function clamp(v, min, max, dflt) {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
}

const save = () => ctx().saveSettingsDebounced();
const chatId = () => { try { return ctx().getCurrentChatId?.() ?? null; } catch { return null; } };

/* ---------- what may happen right now ---------- */

function lastId() {
    return ctx().chat.length - 1;
}

/** A reply is being written right now (the Stop button is up). */
function generating() {
    const stop = document.getElementById('mes_stop');
    return Boolean(stop && getComputedStyle(stop).display !== 'none');
}

/** SillyTavern would swipe now: swipes are on, nothing is being generated, not mid-swipe. */
function idle() {
    const c = ctx();
    if (typeof c.swipe?.isAllowed === 'function') return c.swipe.isAllowed();
    return !generating();
}

/** Why a swipe can't happen now, as a toast. */
function refuse() {
    toast('warning', tr(generating() ? 'eBusy' : 'eSwipeOff'));
}

/** A note makes sense only on the last reply of a character that a swipe would regenerate. */
function canNote(mesId) {
    const c = ctx();
    const msg = c.chat[mesId];
    if (!getSettings().enabled || !msg || mesId !== c.chat.length - 1) return false;
    if (msg.is_user || msg.is_system || msg.extra?.isSmallSys || msg.extra?.swipeable === false) return false;
    // Another extension may make swiping past the last take loop or stop instead of generating.
    const over = msg.extra?.overswipe_behavior;
    if (typeof over === 'string' && over !== 'regenerate') return false;
    // A lone greeting loops through alternate greetings instead of generating.
    return c.chat.length > 1;
}

/** A right swipe on the last reply now would start a new generation. */
function swipeWouldGenerate() {
    const c = ctx();
    const id = lastId();
    const msg = c.chat[id];
    if (!canNote(id) || !idle()) return false;
    if (!Array.isArray(msg.swipes)) return true;
    return Number(msg.swipe_id ?? 0) >= msg.swipes.length - 1;
}

/* ---------- the note travels with exactly one swipe ---------- */

let pending = null; // { chatId, mesId, note, meta, at }
let applied = null; // { chatId, mesId, meta } — waiting for the reply to land

function cardKey() {
    const c = ctx();
    if (c.groupId) return `group:${c.groupId}`;
    return c.characters?.[c.characterId]?.avatar || null;
}

function chipsForSheet() {
    const s = getSettings();
    return [
        ...CHIPS.map(c => ({ id: c.id, group: c.group, label: tr(`c_${c.id}`) })),
        ...normalizeCustomChips(s.custom).map(c => ({ id: c.id, group: 'mine', label: c.label })),
    ];
}

// Cut quotes, by take text and token limit: the sheet asks for the note's cost on every tap.
const quoteCache = new Map();

/** The latest `quoteTakes` rejected takes as quotes, each cut to the player's token limit (or whole). */
async function quotesFor(takes, s) {
    // A take with nothing to quote (only a style block, say) gives its place to an older one.
    const keep = takes.map(t => proseOf(t)).filter(p => p.trim()).slice(-s.quoteTakes);
    const max = s.quoteWhole ? Infinity : s.quoteTokens;
    const c = ctx();
    // Another API or tokenizer counts differently: its cuts are its own.
    let model = '';
    try { model = c.mainApi === 'openai' ? String(c.getChatCompletionModel?.() ?? '') : ''; } catch { /* no model yet */ }
    const counter = `${c.mainApi}|${c.powerUserSettings?.tokenizer}|${model}`;
    const out = [];
    for (const prose of keep) {
        const key = `${counter}\u0000${max}\u0000${prose}`;
        if (!quoteCache.has(key)) {
            quoteCache.set(key, await cutToTokens(prose, max, tokens));
            if (quoteCache.size > 40) quoteCache.delete(quoteCache.keys().next().value);
        }
        out.push(quoteCache.get(key));
    }
    return out;
}

async function noteFor(mesId, state) {
    const c = ctx();
    const s = getSettings();
    const msg = c.chat[mesId];
    const rejected = s.noRepeat && state.rejected ? (msg.swipes ?? [msg.mes]).filter(t => String(t ?? '').trim()) : [];
    return buildNote({
        chips: state.chips,
        custom: normalizeCustomChips(s.custom),
        free: state.free,
        rejected: await quotesFor(rejected, s),
        quoted: true,
        maxRejected: s.quoteTakes,
        names: { user: c.name1, char: msg.name || c.name2 },
        nonce: s.nonce ? randomNonce() : '',
    });
}

async function tokens(text) {
    if (!text) return 0;
    const c = ctx();
    try {
        // A tokenizer that is down may answer 0: then a quote would go whole without the player asking.
        if (typeof c.getTokenCountAsync === 'function') {
            const n = Number(await c.getTokenCountAsync(text, 0));
            if (Number.isFinite(n) && n > 0) return n;
        }
    } catch { /* fall through */ }
    return Math.ceil(text.length / 3.5);
}

function openNote(mesId = lastId()) {
    if (!canNote(mesId)) { toast('info', tr('eNotLast')); return; }
    if (!idle()) { refuse(); return; }
    const c = ctx();
    const s = getSettings();
    const msg = c.chat[mesId];
    const all = chipsForSheet();
    const known = new Set(all.map(x => x.id));
    const key = cardKey();
    const hasRejected = (msg.swipes ?? [msg.mes]).some(t => String(t ?? '').trim());
    dock.sheet({
        charName: msg.name || c.name2,
        chips: all,
        top: key ? topChips(s.chipStats[key], 3, known) : [],
        rejected: s.noRepeat,
        hasRejected: s.noRepeat && hasRejected,
        cost: async (state) => tokens(await noteFor(mesId, state)),
        canGo: () => { if (idle()) return true; refuse(); return false; },
        onGo: (state) => shootWithNote(mesId, state),
    });
}

async function shootWithNote(mesId, state) {
    const c = ctx();
    const msg = c.chat[mesId];
    if (!canNote(mesId) || !msg) { toast('info', tr('eNotLast')); return; }
    if (!idle()) { refuse(); return; }
    const note = await noteFor(mesId, state);
    // Counting the quotes takes a moment: the chat may have moved on meanwhile.
    if (!canNote(mesId) || ctx().chat[mesId] !== msg) { toast('info', tr('eNotLast')); return; }
    if (!idle()) { refuse(); return; }
    const s = getSettings();
    const key = cardKey();
    if (key && state.chips.length) {
        const stats = s.chipStats[key] && typeof s.chipStats[key] === 'object' ? s.chipStats[key] : {};
        for (const id of state.chips) stats[id] = (Number(stats[id]) || 0) + 1;
        s.chipStats[key] = stats;
        pruneStats(s);
        save();
    }
    const meta = { made: 'note', chips: state.chips, free: state.free };
    pending = { chatId: chatId(), mesId, note, meta, at: Date.now() };
    await shootTake(mesId);
}

function pruneStats(s) {
    const keys = Object.keys(s.chipStats);
    if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete s.chipStats[k];
}

/** A right swipe past the last take, through SillyTavern's own swipe with all its checks. */
async function shootTake(mesId = lastId()) {
    const c = ctx();
    const msg = c.chat[mesId];
    if (!msg) return;
    if (!idle()) { refuse(); pending = null; return; }
    try {
        // Resolves after the generation it started has finished (or right away if SillyTavern refused).
        await c.swipe.to(null, 'right', { forceMesId: mesId, forceSwipeId: Array.isArray(msg.swipes) ? msg.swipes.length : 1 });
    } catch (e) {
        console.error('[Takes] swipe failed', e);
    } finally {
        // Either the interceptor took the note, or this swipe never generated: never let it wait for another one.
        pending = null;
    }
}

// SillyTavern calls this before building every prompt (manifest: generate_interceptor).
globalThis.takesInterceptor = async function (_chat, _contextSize, _abort, type) {
    const c = ctx();
    const s = getSettings();
    let text = '';
    try {
        if (s.enabled && type === 'swipe') {
            const id = c.chat.length - 1;
            const msg = c.chat[id];
            const fresh = pending && Date.now() - pending.at < PENDING_TTL;
            if (fresh && pending.chatId === chatId() && pending.mesId === id) {
                text = pending.note;
                applied = { chatId: pending.chatId, mesId: id, meta: pending.meta };
            } else if (msg && (s.always || s.nonce)) {
                text = buildNote({
                    rejected: s.always ? await quotesFor((msg.swipes ?? []).filter(t => String(t ?? '').trim()), s) : [],
                    quoted: true,
                    maxRejected: s.quoteTakes,
                    names: { user: c.name1, char: msg.name || c.name2 },
                    nonce: s.nonce ? randomNonce() : '',
                });
            }
        }
    } catch (e) {
        console.error('[Takes] note failed', e);
        text = '';
    }
    // Only a swipe uses up the note. A quiet request of another extension that runs while SillyTavern
    // is still animating the swipe must not eat it (it gets no note: the prompt is cleared for it).
    if (type === 'swipe') pending = null;
    setPrompt(text);
};

function setPrompt(text) {
    const c = ctx();
    // 1 = in chat, depth 0 = right after the last message; 0 = system role.
    c.setExtensionPrompt(PROMPT_KEY, text, 1, 0, false, 0);
}

/* ---------- events ---------- */

// A plain swipe on its way: { chatId, mesId, takes, run } as they were before it. The swipes themselves are
// counted from the chat (blindRun), not here: a counter in memory would start over after every reload.
let offerDue = null;

function onSwiped(mesId) {
    const c = ctx();
    const msg = c.chat[Number(mesId)];
    if (!msg || !Array.isArray(msg.swipes)) return;
    // A brand-new take: SillyTavern starts it with the old take's extra, so drop our marks
    // (the old take keeps its own copy in swipe_info).
    if (Number(msg.swipe_id) >= msg.swipes.length) {
        if (msg.extra && typeof msg.extra === 'object') delete msg.extra[META_KEY];
        // a take with a note is not a "blind" swipe
        offerDue = pending ? null : { chatId: chatId(), mesId: Number(mesId), takes: msg.swipes.length, run: blindRun(msg) };
    }
}

function onReceived(mesId, type) {
    if (type !== 'swipe' || !applied) return;
    const c = ctx();
    const id = Number(mesId);
    if (applied.chatId !== chatId() || applied.mesId !== id) { applied = null; return; }
    const msg = c.chat[id];
    if (msg) setMeta(msg, Number(msg.swipe_id), applied.meta);
    applied = null;
}

function onEnded() {
    setPrompt('');
    // `applied` stays: with streaming, MESSAGE_RECEIVED comes after GENERATION_ENDED.
    // It is dropped when the next generation starts.
    if (!offerDue) return;
    setTimeout(() => {
        const due = offerDue;
        const id = lastId();
        if (!due || due.chatId !== chatId() || due.mesId !== id || !idle()) return;
        const msg = ctx().chat[id];
        // The new take is not here yet (a request of another extension ended first) or never came.
        if (!Array.isArray(msg?.swipes) || msg.swipes.length <= due.takes) return;
        offerDue = null;
        const s = getSettings();
        if (!s.enabled || !offerReached(due.run, blindRun(msg), s.offerAfter)) return;
        if (!canNote(id) || dock.isOpen()) return;
        dock.bar({
            text: tr('offer', msg.swipes.length),
            actions: [
                { label: tr('offerBtn'), icon: 'fa-pen-nib', primary: true, fn: () => openNote(id) },
                { aria: tr('dismiss'), icon: 'fa-xmark', quiet: true },
            ],
            hideAfter: 12000,
        });
    }, 350);
}

function watch() {
    const c = ctx();
    const es = c.eventSource;
    const et = c.eventTypes || c.event_types;
    if (!es?.on || !et) return;
    es.on(et.MESSAGE_SWIPED, onSwiped);
    es.on(et.MESSAGE_RECEIVED, onReceived);
    if (et.MESSAGE_SWIPE_DELETED) {
        es.on(et.MESSAGE_SWIPE_DELETED, (d) => {
            offerDue = null;
            // SillyTavern saves the chat right after this event.
            renumberFrom(ctx().chat[Number(d?.messageId)], Number(d?.swipeId));
        });
    }
    // Before the interceptor of this generation runs: a leftover from a reply that never landed must not stick.
    if (et.GENERATION_STARTED) es.on(et.GENERATION_STARTED, (_type, _opts, dryRun) => { if (!dryRun) applied = null; });
    for (const name of ['GENERATION_ENDED', 'GENERATION_STOPPED']) if (et[name]) es.on(et[name], name === 'GENERATION_STOPPED' ? () => { offerDue = null; onEnded(); } : onEnded);
    for (const name of ['GENERATION_ENDED', 'GENERATION_STOPPED']) if (et[name]) es.on(et[name], () => setTimeout(payOwedSave, 700));
    for (const name of ['CHAT_CHANGED', 'MESSAGE_SENT', 'MESSAGE_DELETED']) {
        if (et[name]) es.on(et[name], () => { offerDue = null; pending = null; applied = null; if (name === 'CHAT_CHANGED') setPrompt(''); dock.close(); });
    }
}

/* ---------- guard, long press and right click on the swipe arrow ---------- */

let swallowClick = false;
let pressTimer = null;
let pressAt = null;

function askGuard(byKey = false) {
    dock.bar({
        focus: byKey,
        text: tr('guard'),
        actions: [
            { label: tr('guardYes'), icon: 'fa-check', primary: true, fn: () => shootTake(lastId()) },
            { label: tr('guardNote'), icon: 'fa-pen-nib', fn: () => openNote(lastId()) },
            { aria: tr('guardNo'), icon: 'fa-xmark', quiet: true },
        ],
        hideAfter: 8000,
    });
}

function gestureAllowedHere(target) {
    const c = ctx();
    if (c.powerUserSettings?.gestures === false) return false;
    if (c.Popup?.util?.isPopupOpen?.()) return false;
    if (!target?.closest?.('#sheld')) return false;
    if (target.closest('#tk-dock')) return false;
    if (document.getElementById('curEditTextarea')) return false;
    const arrows = document.querySelectorAll('#chat .swipe_right');
    const arrow = arrows[arrows.length - 1];
    return Boolean(arrow && arrow.offsetParent !== null);
}

function onSwipedLeft(e) {
    const s = getSettings();
    if (!s.enabled || s.guard === 'off') return;
    if (!gestureAllowedHere(e.target) || !swipeWouldGenerate()) return;
    // Our listener runs in the capture phase, before SillyTavern's own one on document.
    e.stopImmediatePropagation();
    e.stopPropagation();
    askGuard();
}

const arrowOf = (t) => t?.closest?.('#chat .last_mes .swipe_right');

function onClickCapture(e) {
    if (swallowClick && arrowOf(e.target)) {
        swallowClick = false;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
    }
    const s = getSettings();
    if (!s.enabled || s.guard !== 'always' || !arrowOf(e.target)) return;
    if (!e.isTrusted || !swipeWouldGenerate()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    askGuard();
}

/** The right arrow key swipes too. The same conditions as SillyTavern's own, so we ask only where it would swipe. */
function onArrowKey(e) {
    if (e.key !== 'ArrowRight' || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    const s = getSettings();
    if (!s.enabled || s.guard !== 'always') return;
    const at = document.activeElement;
    const chatInput = document.getElementById('send_textarea');
    if (chatInput?.value || (at !== chatInput && at?.matches?.('input, textarea, select, video, [contenteditable="true"]'))) return;
    if (at?.closest?.('#tk-dock') || ctx().Popup?.util?.isPopupOpen?.()) return;
    for (const id of ['character_popup', 'shadow_select_chat_popup']) {
        const box = document.getElementById(id);
        if (box && getComputedStyle(box).display !== 'none') return;
    }
    if (document.body.classList.contains('nGY2_body_scrollbar') || !swipeWouldGenerate()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    askGuard(true);
}

function onContextMenu(e) {
    if (!getSettings().enabled || !arrowOf(e.target) || !canNote(lastId())) return;
    e.preventDefault();
    // Android sends this for a long press as well, next to our own timer: one sheet, not two.
    cancelPress();
    if (dock.isOpen('sheet')) return;
    openNote(lastId());
}

function onPointerDown(e) {
    if (e.pointerType !== 'touch' || !getSettings().enabled || !arrowOf(e.target)) return;
    clearTimeout(pressTimer);
    pressAt = { x: e.clientX, y: e.clientY };
    pressTimer = setTimeout(() => {
        pressTimer = null;
        if (!canNote(lastId()) || dock.isOpen('sheet')) return;
        swallowClick = true;
        setTimeout(() => { swallowClick = false; }, 1200);
        navigator.vibrate?.(12);
        openNote(lastId());
    }, 550);
}

function cancelPress(e) {
    if (!pressTimer) return;
    if (e?.type === 'pointermove' && pressAt && Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) < 10) return;
    clearTimeout(pressTimer);
    pressTimer = null;
}

/* ---------- message button ---------- */

const BTN_HTML = '<div class="mes_button tk-open fa-solid fa-film" role="button" tabindex="0"></div>';

function addButtons() {
    const title = tr('vTitle');
    const put = (box) => {
        if (!box || box.querySelector('.tk-open')) return;
        const picker = box.querySelector('.mes_swipe_picker');
        if (picker) picker.insertAdjacentHTML('afterend', BTN_HTML);
        else box.insertAdjacentHTML('afterbegin', BTN_HTML);
    };
    put(document.querySelector('#message_template .extraMesButtons'));
    for (const box of document.querySelectorAll('#chat .mes .extraMesButtons')) put(box);
    for (const b of document.querySelectorAll('.tk-open')) { b.title = title; b.setAttribute('aria-label', title); }
}

function onOpenButton(e) {
    const b = e.target.closest?.('.tk-open');
    if (!b) return;
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    const mesId = Number(b.closest('.mes')?.getAttribute('mesid'));
    if (!Number.isInteger(mesId)) return;
    openViewer(viewerApi, mesId).catch(err => console.error('[Takes] viewer failed', err));
}

/* ---------- what the viewer may do ---------- */

function toast(kind, text) {
    const t = globalThis.toastr;
    if (t?.[kind]) t[kind](text, tr('title'), { timeOut: 3500 });
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const ta = Object.assign(document.createElement('textarea'), { value: text });
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.append(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    }
}

// SillyTavern clears the chat before it loads another one and does not save it first. A save that lands in
// that moment writes a half-empty chat over the file, so Takes never saves on a timer of its own:
// - small marks (circle, margin note) go through SillyTavern's own debounced save, which it cancels
//   whenever it clears the chat or swipes;
// - bigger changes are saved right away, and only while the changed message still sits in the chat.
let stSaveDebounced = null;
let stUpdateSwipeCounter = null;
import('../../../../script.js')
    .then((m) => {
        if (typeof m.saveChatDebounced === 'function') stSaveDebounced = m.saveChatDebounced;
        if (typeof m.updateSwipeCounter === 'function') stUpdateSwipeCounter = m.updateSwipeCounter;
    })
    .catch(() => { /* another layout of SillyTavern: the guarded save below is used */ });

const stillInChat = (mesId, msg) => ctx().chat?.[mesId] === msg;

async function saveNow(mesId, msg) {
    if (!stillInChat(mesId, msg)) return false;
    try {
        await ctx().saveChat();
        return true;
    } catch (e) {
        console.error('[Takes] save failed', e);
        return false;
    }
}

// A mark set while a reply is being written waits for its end: until then the chat holds a half-written take.
let owedSave = null;

function payOwedSave() {
    if (!owedSave || generating()) return;
    const { mesId, msg } = owedSave;
    owedSave = null;
    saveSoon(mesId, msg);
}

function saveSoon(mesId, msg) {
    if (!stillInChat(mesId, msg)) return;
    if (generating()) { owedSave = { mesId, msg }; return; }
    if (stSaveDebounced) stSaveDebounced();
    else saveNow(mesId, msg);
}

/** Copies the shown text and extra back into swipe_info, as SillyTavern does before a swipe. */
function syncShownToInfo(msg, mesId) {
    const c = ctx();
    const i = Number(msg.swipe_id ?? 0);
    if (!Array.isArray(msg.swipe_info)) msg.swipe_info = [];
    if (c.chatMetadata?.tainted || c.chat.length > 1 || mesId > 0) msg.swipes[i] = msg.mes;
    msg.swipe_info[i] = {
        ...(msg.swipe_info[i] || {}),
        send_date: msg.send_date,
        gen_started: msg.gen_started,
        gen_finished: msg.gen_finished,
        extra: structuredClone(msg.extra ?? {}),
    };
}

function ensureSwipeArrays(msg) {
    if (!Array.isArray(msg.swipes)) {
        msg.swipes = [msg.mes ?? ''];
        msg.swipe_id = 0;
    }
    if (typeof msg.swipe_id !== 'number') msg.swipe_id = 0;
    if (!Array.isArray(msg.swipe_info)) msg.swipe_info = [];
    for (let i = 0; i < msg.swipes.length; i++) {
        if (!msg.swipe_info[i] || typeof msg.swipe_info[i] !== 'object') {
            msg.swipe_info[i] = { send_date: msg.send_date, gen_started: undefined, gen_finished: undefined, extra: {} };
        }
    }
}

async function showTake(mesId, i) {
    const c = ctx();
    const msg = c.chat[mesId];
    if (!msg || !Array.isArray(msg.swipes) || i < 0 || i >= msg.swipes.length) return false;
    if (i === Number(msg.swipe_id)) return true;
    if (generating()) { toast('warning', tr('eBusy')); return false; }

    if (mesId === lastId() && idle()) {
        // SillyTavern's own swipe: animation, counters and events included.
        await c.swipe.to(null, i > Number(msg.swipe_id) ? 'right' : 'left', { source: 'swipe_picker', forceMesId: mesId, forceSwipeId: i });
        if (Number(msg.swipe_id) !== i) return false;
        // Its save waits a second and is cancelled by a chat switch or reload: save the choice now.
        await saveNow(mesId, msg);
        return true;
    }

    // An older message (SillyTavern only swipes the last one), or swipes are turned off in SillyTavern:
    // switch it the way SillyTavern would.
    ensureSwipeArrays(msg);
    syncShownToInfo(msg, mesId);
    const info = msg.swipe_info[i] || {};
    msg.swipe_id = i;
    msg.mes = msg.swipes[i];
    msg.send_date = info.send_date ?? msg.send_date;
    msg.gen_started = info.gen_started;
    msg.gen_finished = info.gen_finished;
    msg.extra = structuredClone(info.extra ?? {});
    c.updateMessageBlock(mesId, msg);
    // updateMessageBlock redraws the text only; the "2/3" counter is SillyTavern's to refresh.
    try { await stUpdateSwipeCounter?.(mesId); } catch { /* the counter is cosmetic */ }
    const et = c.eventTypes || c.event_types;
    await c.eventSource.emit(et.MESSAGE_SWIPED, mesId);
    await saveNow(mesId, msg);
    return true;
}

async function addTake(mesId, text, meta) {
    const c = ctx();
    const msg = c.chat[mesId];
    if (!msg || msg.is_user) return null;
    if (generating()) { toast('warning', tr('eBusy')); return null; }
    ensureSwipeArrays(msg);
    syncShownToInfo(msg, mesId);
    msg.swipes.push(text);
    const idx = msg.swipes.length - 1;
    // Written at its own index: an old chat may carry leftover swipe_info entries past the last swipe.
    msg.swipe_info[idx] = {
        send_date: new Date().toISOString(),
        gen_started: undefined,
        gen_finished: undefined,
        extra: { [META_KEY]: structuredClone(meta) },
    };
    if (c.chatMetadata) c.chatMetadata.tainted = true;
    // The new take is saved even if showing it fails: it must not live only in memory.
    if (!(await showTake(mesId, idx))) await saveNow(mesId, msg);
    // And once more a second later: Windows may hold the chat file for a moment (antivirus, indexing), and then
    // SillyTavern's save fails without telling us. A spliced take can't be shot again.
    saveSoon(mesId, msg);
    return idx;
}

const viewerApi = {
    ctx,
    msg: (mesId) => ctx().chat[mesId],
    isLast: (mesId) => mesId === lastId(),
    canNote,
    openNote,
    showTake,
    addTake,
    copy: copyText,
    toast,
    chipLabel: (id) => chipLabelOf(id, normalizeCustomChips(getSettings().custom)),
    format: (text, mesId) => {
        const c = ctx();
        const msg = c.chat[mesId] || {};
        try {
            return c.messageFormatting(text, msg.name, Boolean(msg.is_system), Boolean(msg.is_user), mesId);
        } catch {
            const d = document.createElement('div');
            d.textContent = text;
            return d.innerHTML.replace(/\n/g, '<br>');
        }
    },
    setMeta: (mesId, i, patch) => {
        const msg = ctx().chat[mesId];
        if (msg && setMeta(msg, i, patch)) saveSoon(mesId, msg);
    },
};

/* ---------- start ---------- */

function init() {
    const c = ctx();
    setLanguage(c.getCurrentLocale?.() || localStorage.getItem('language') || navigator.language);
    const settings = getSettings();
    save();
    document.body.classList.toggle('tk-off', !settings.enabled);

    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (container && !container.querySelector('.tk-panel')) {
        renderSettings(container, {
            settings,
            save: () => { save(); document.body.classList.toggle('tk-off', !settings.enabled); if (!settings.enabled) { dock.close(); setPrompt(''); pending = null; } },
        });
    }

    addButtons();
    const et = c.eventTypes || c.event_types;
    for (const name of ['CHARACTER_MESSAGE_RENDERED', 'CHAT_CHANGED', 'MORE_MESSAGES_LOADED', 'MESSAGE_UPDATED']) {
        if (et?.[name]) c.eventSource.on(et[name], () => setTimeout(addButtons, 0));
    }
    watch();

    document.addEventListener('click', onOpenButton);
    document.addEventListener('keydown', onOpenButton);
    document.addEventListener('swiped-left', onSwipedLeft, true);
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('keydown', onArrowKey, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    for (const t of ['pointerup', 'pointercancel', 'pointermove']) document.addEventListener(t, cancelPress, true);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
