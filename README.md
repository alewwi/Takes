# Дубли · Takes

Расширение для SillyTavern про свайпы. Каждый вариант ответа здесь — дубль, как на съёмке: его можно переснять с пометкой «что не так», отметить лучший, сравнить с другим по словам и смонтировать новый дубль из лучших абзацев разных.

**Лишних запросов к модели нет.** Пометка уходит вместе со свайпом, который вы и так делаете, и только с ним. Сравнение и монтаж работают у вас в браузере.

## Свайп с пометкой

Нажмите правой кнопкой на стрелку свайпа (на телефоне — подержите палец на стрелке) или выберите «Новый дубль с пометкой» в окне дублей. Откроется шторка над полем ввода:

- **Что не так:** пишет за меня, штампы, не тот тон, слишком быстро, топчется на месте, не по характеру, повторяется, нелогично, длинно, коротко.
- **Чего хочется:** больше диалогов, действия, чувств, деталей, поворот, смешнее, мрачнее, нежнее.
- **Своими словами** — любое пожелание, например «пусть он промолчит».
- **Показать отвергнутые дубли** — модель увидит, как начинались последние дубли, и не станет их повторять. Рядом видно, сколько токенов добавит пометка.

Пометки, которые вы чаще ставите этой карточке, собираются в ряд «Часто для…» наверху. В настройках можно добавить свои кнопки.

Если свайпнуть два раза подряд без пометки, над полем ввода появится подсказка: «Подсказать модели, что не так?» Число свайпов меняется в настройках, 0 — не подсказывать. Свайпы считаются по самому чату, поэтому счёт не сбивается после перезагрузки страницы.

## Окно дублей

Кнопка с плёнкой в меню сообщения (⋯) открывает все дубли этого ответа. Работает и для старых сообщений.

- **Контактный лист.** Все дубли кадрами на плёнке. Нажмите на номер дубля — он обведётся красным маркером как лучший. Под каждым кадром — пометка на полях. Можно показать дубль в чате, скопировать, отправить в сравнение или в монтаж. Видно, какой дубль снят по пометке, а какой смонтирован.
- **Сравнить.** Два дубля в одном тексте: зачёркнутое есть только в A, подсвеченное — только в B. Кружки показывают, сколько слов у дублей общих. «Только различия» сворачивает совпадающие куски.
- **Монтаж.** Нажимайте на абзацы разных дублей — они встают в склейку. Порядок меняется стрелками, текст можно подправить руками. «Сохранить как новый дубль» добавляет его к остальным и показывает в чате. Старые дубли не меняются.

Отметки, пометки и происхождение дубля хранятся в самом чате, у своего дубля. При удалении свайпа они не съезжают на соседний.

**Оформление в ответах.** Если в ответах есть блоки HUD, виджеты, стили, `<details>`, комментарии или служебные строки в квадратных скобках, «Дубли» отделяют от них сам текст сцены. В кадре сначала видно начало сцены, а «Целиком, с оформлением» раскрывает дубль так, как он выглядит в чате. Сравнение, число слов и цитаты в пометке берут только текст сцены. В монтаже блок оформления — один кусок с подписью вроде `<time>` или `[HUD]`, его можно взять целиком.

## Предохранитель

На телефоне легко случайно смахнуть сообщение и потратить запрос. По умолчанию свайп пальцем на последнем дубле сначала спрашивает: «Снять новый дубль?» — «Да», «С пометкой» или «Нет». В настройках можно спрашивать и при нажатии на стрелку или выключить вопрос совсем. Листать уже снятые дубли можно без вопросов.

## Настройки

**Расширения → Дубли**:

- показывать ли модели отвергнутые дубли, сколько последних и сколько токенов из каждого (или целиком);
- «Каждый новый дубль — непохожим»: цитаты отвергнутых дублей уходят и с обычным свайпом, без пометки;
- защита от кэша прокси: случайная метка в запросе, чтобы прокси с кэшем не вернул тот же самый ответ;
- свои пометки;
- после скольких свайпов подряд подсказывать пометку;
- когда спрашивать перед новым дублем.

## Что уходит модели

Пометка — короткое служебное сообщение сразу после вашей последней реплики, на английском (так модели понимают её лучше всего). Язык ответа она не меняет. Пример:

```
[OOC: a note from Вера for this reply only]
Вера rejected the previous version of Марк's reply. Write a new version of this reply that fixes it:
- Avoid cliches and stock phrases. Use fresh, concrete wording.
Rejected versions. Do not reuse their wording or their events:
1. "…"
Keep the language and formatting of the story. Do not mention this note in the reply.
```

После ответа пометка убирается сама: в следующие запросы она не попадает.

## Совместимость

- Встроенный список свайпов Таверны (закладка в меню сообщения) остаётся как есть. «Дубли» его дополняют.
- С TavernOS HUD: при новом свайпе HUD и «Дубли» каждый чистят свои данные, чужие не трогают.
- С «Повтор+» (Retry Plus): если ответ оборвался и «Повтор+» сам делает свайп, это обычный свайп без пометки.
- Если другое расширение показывает в чате свою копию ответа (дописанные блоки, перевод чата), окно дублей показывает дубль так же, как чат.
- Работает в групповых чатах: пометка обращается к тому персонажу, чей ответ переснимается.

## Установка

В Таверне: **Расширения → Установить расширение**, вставьте ссылку `https://github.com/alewwi/Takes`.

---

# Takes

A SillyTavern extension about swipes. Every variant of a reply is a take: shoot it again with a note on what was wrong, circle the best one, compare two takes word by word and splice a new take out of the best paragraphs.

**No extra requests to the model.** A note rides along with the swipe you make anyway, and only with that one. Comparing and splicing happen in your browser.

## Swipe with a note

Right-click the swipe arrow (on a phone, hold your finger on it) or pick "New take with a note" in the takes window. A sheet opens above the input:

- **What was wrong:** writes for me, cliches, wrong tone, too fast, going nowhere, out of character, repeats itself, illogical, too long, too short.
- **What I want:** more dialogue, action, feelings, details, a twist, funnier, darker, softer.
- **In your own words**: anything, e.g. "let him stay silent".
- **Show the rejected takes**: the model sees how the last takes began and steers away from them. The token cost of the note is shown next to it.

The notes you use most for a card gather in an "Often for…" row at the top. You can add your own buttons in the settings.

After two plain swipes in a row, a hint offers to add a note. The number is in the settings; 0 turns it off. Swipes are counted from the chat itself, so a page reload does not reset the count.

## Takes window

The film button in the message menu (⋯) opens all takes of that reply, older messages included.

- **Contact sheet.** Every take as a frame on film. Tap a take number to circle it in red as the best. Each frame has a margin note. Show a take in chat, copy it, or send it to Compare or Splice. You can see which take was shot with a note and which was spliced.
- **Compare.** Two takes in one text: crossed out is only in A, highlighted is only in B. The circles show how many words they share. "Differences only" folds the matching parts.
- **Splice.** Tap paragraphs of different takes to put them on the reel. Reorder them with the arrows and touch up the text if you like. "Save as a new take" adds it to the others and shows it in chat. The old takes stay as they were.

Circles, notes and the origin of a take are stored in the chat, with that very take. Deleting a swipe does not shift them onto a neighbour.

**Markup in replies.** If replies carry HUD blocks, widgets, styles, `<details>`, comments or bracketed service lines, Takes separates the scene itself from them. A frame opens with the start of the scene, and "In full, with the markup" shows the take as it looks in chat. Compare, word counts and the quotes in a note use the scene text only. In Splice a markup block is one piece labelled like `<time>` or `[HUD]`, taken whole.

## Safety catch

On a phone it is easy to swipe by accident and spend a request. By default, a finger swipe on the last take first asks "Shoot a new take?" with Yes, With a note and No. The settings can make the arrow ask too, or turn the question off. Paging through existing takes never asks.

## Settings

**Extensions → Takes**:

- whether the model sees the rejected takes, how many of the latest and how many tokens of each (or all of it);
- "Make every new take different": quotes of rejected takes go with a plain swipe too, without a note;
- proxy cache guard: a random tag in the request, so a caching proxy does not return the very same reply;
- your own notes;
- after how many swipes in a row to suggest a note;
- when to ask before a new take.

## What the model gets

A short system note right after your last message, in English (models follow it best). It does not change the language of the reply. Example:

```
[OOC: a note from Vera for this reply only]
Vera rejected the previous version of Mark's reply. Write a new version of this reply that fixes it:
- Avoid cliches and stock phrases. Use fresh, concrete wording.
Rejected versions. Do not reuse their wording or their events:
1. "…"
Keep the language and formatting of the story. Do not mention this note in the reply.
```

It is removed after the reply and never reaches later requests.

## Compatibility

- SillyTavern's own swipe list (in the message menu) stays as it is; Takes adds to it.
- With TavernOS HUD: on a new swipe, HUD and Takes each clear their own data and leave the other's alone.
- With Retry Plus: if a reply was cut off and Retry Plus swipes on its own, that is a plain swipe without a note.
- If another extension shows its own copy of a reply in chat (added blocks, chat translation), the takes window shows the take the same way.
- Works in group chats: the note speaks about the character whose reply is being reshot.

## Install

In SillyTavern: **Extensions → Install extension**, paste `https://github.com/alewwi/Takes`.
