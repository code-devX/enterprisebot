import { $, el } from './dom.js';
import { state } from './store.js';

let commands = [];
let matches = [];
let cursor = 0;

export function initPalette(staticCommands) {
  commands = staticCommands;

  const box = $('#palette');
  const input = $('#palette-input');

  $('#open-palette').addEventListener('click', open);
  box.querySelector('[data-close-palette]').addEventListener('click', close);
  input.addEventListener('input', () => refresh(input.value));

  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || (event.key === 'n' && event.ctrlKey)) {
      event.preventDefault();
      cursor = Math.min(cursor + 1, matches.length - 1);
      paint();
    } else if (event.key === 'ArrowUp' || (event.key === 'p' && event.ctrlKey)) {
      event.preventDefault();
      cursor = Math.max(cursor - 1, 0);
      paint();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(matches[cursor]);
    } else if (event.key === 'Escape') {
      close();
    }
  });

  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (document.body.dataset.view === 'console') open();
    }
  });
}

function open() {
  const box = $('#palette');
  box.hidden = false;
  const input = $('#palette-input');
  input.value = '';
  refresh('');
  input.focus();
}

function close() {
  $('#palette').hidden = true;
}

/** Subsequence match, so "stpt" finds "stats.points". */
function score(query, label) {
  if (query === '') return 0;
  const haystack = label.toLowerCase();
  let index = 0;
  let gaps = 0;
  for (const character of query.toLowerCase()) {
    const found = haystack.indexOf(character, index);
    if (found === -1) return -1;
    gaps += found - index;
    index = found + 1;
  }
  return 1000 - gaps;
}

function refresh(query) {
  const entries = [
    ...commands,
    ...state.teams.map((team) => ({
      kind: 'team',
      label: `${team.code} — ${team.name}`,
      hint: state.subscriptions.has(team.code) ? 'following' : 'not followed',
      run: (actions) => actions.openTeam(team.code),
    })),
  ];

  matches = entries
    .map((entry) => ({ entry, rank: score(query, entry.label) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 8)
    .map(({ entry }) => entry);

  cursor = 0;
  paint();
}

function paint() {
  $('#palette-results').replaceChildren(
    ...matches.map((entry, index) =>
      el(
        'li',
        {
          class: index === cursor ? 'is-active' : '',
          onMouseenter: () => {
            cursor = index;
            paint();
          },
          onClick: () => run(entry),
        },
        [
          el('span', { class: 'palette__kind', text: entry.kind }),
          el('span', { text: entry.label }),
          entry.hint ? el('span', { class: 'palette__hint', text: entry.hint }) : null,
        ],
      ),
    ),
  );
}

let actions = {};

export function setPaletteActions(value) {
  actions = value;
}

function run(entry) {
  if (!entry) return;
  close();
  entry.run(actions);
}
