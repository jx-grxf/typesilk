# typesilk design

The material is a printed page: ink on paper, set large, with one colour for what
matters. Tokens live in [`src/styles/tokens.css`](src/styles/tokens.css), and `/design` on the live
site shows every token and component in every theme, rendered by the app's own code.

## Principles

1. **Type is the interface.** The test is set at headline size. Hierarchy comes from
   size and weight; figures are lining and tabular so numbers don't jitter.
2. **One colour for what matters.** `--accent` marks the caret, mistakes, records and
   state worth noticing: a toggle that is on, today's daily before you typed it, the
   current item in a menu. Nothing decorative gets colour.
3. **Hairlines between things, surfaces on controls.** Rows and sections are split by
   1 px rules. Anything you can press has a quiet surface and an edge. Only overlays
   (command palette, menus, text editor) get a shadow.
4. **Everything that moves, moves on a spring.** Moving things retarget one spring
   instead of starting a new animation, so speed carries over between keystrokes.
   Colour and hover changes fade quickly; nothing loops while you type.
5. **Numbers are measured.** Every figure comes from your keystrokes. No estimates, no
   decoration that looks like data.

## Colour

Six roles per theme. Noir, paper, forest and klein are open from the start; ash, plum,
sepia, void and rosso open at level 5, 10, 15, 20 and 30. Contrast against `--bg`:

| Token | Use | noir | paper | forest | klein | ash | plum | sepia | void | rosso |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `--ink` | typed text, primary text, values | 16.9 | 15.6 | 14.7 | 8.5 | 13.6 | 15.3 | 12.8 | 17.8 | 8.0 |
| `--muted` | secondary text, labels, the active word | 7.2 | 4.9 | 7.3 | 6.2 | 5.6 | 7.6 | 7.0 | 7.6 | 6.1 |
| `--dim` | untyped text, large quiet text | 3.6 | 3.2 | 4.2 | 3.6 | 3.4 | 3.7 | 3.6 | 3.5 | 3.5 |
| `--rule` | hairlines, never text | 1.3 | 1.3 | 1.3 | 1.4 | 1.3 | 1.4 | 1.3 | 1.3 | 1.3 |
| `--accent` | caret, mistakes, records, selection | 5.9 | 4.1 | 9.5 | 6.7 | 5.7 | 7.4 | 6.4 | 11.7 | 6.6 |

Text below 24 px uses `--muted` or `--ink`. `--dim` only works for the large test text
and placeholders, where 3:1 is enough.

Themes are attribute scopes: any element with `data-theme` draws its subtree in that
theme, which is how the theme menu and `/design` show all nine at once. Tokens derived
from the colours (`--hairline` and the control tokens) are declared again inside every
scope, because a custom property is resolved where it is declared.

## Controls

A control never reads as a stray word. It has a surface, an edge and a target of at
least `--tap` (38 px, 44 px on touch screens).

| Token | Value | Use |
| --- | --- | --- |
| `--control` | ink at 4 % | a control at rest, a track |
| `--control-hover` | ink at 9 % | under the pointer, the menu highlight |
| `--control-on` | ink at 14 % | the chosen option, the current page |
| `--control-line` | ink at 16 % | a control's edge |
| `--control-line-strong` | ink at 32 % | an edge under the pointer, keycaps, avatars |
| `--radius-pill` / `--radius` | 999 px / 10 px | pills and tracks / rows inside a menu |

All five are ink over transparent, so they hold on every background from paper to rosso.
The one action a screen is about (one more, create room, start race, type today's daily)
is a `primary` button: a block of ink with the background as its text. A screen has one.
Keys are drawn as keycaps (`.key`) wherever the interface names one.

### Glass

Liquid glass is the material for controls, on by default and switched off under
Settings › Look (or "liquid glass" in the palette); off draws the same controls flat.
It lives in [`src/styles/glass.css`](src/styles/glass.css) and touches only what you press, plus
the menus and the palette that float over the text. Pages, sections and cards stay paper.

- A body is a translucent tint with a sheen at the top, light on its upper left rim, fainter
  light on the lower right, and a soft lift. The chosen option is a brighter lens on its track.
- A light follows the pointer inside the control (`src/glass.ts` sets `--mx` and `--my` on the
  control under it); pressing squeezes the glass to 96 % on `--spring-snappy`.
- On paper and ash the glass is lighter than the page, as a lens would be; on the dark themes
  it is ink at a low strength.
- Only the floating menus and the palette blur what is behind them. The bars sit on a plain
  background where a blur would show nothing and cost frames while you type. There is no SVG
  refraction: it only runs in Chromium and has nothing to bend on a plain page.
- `prefers-reduced-transparency` gets solid menus, `prefers-reduced-motion` no squeeze.

## Type

- **Newsreader** (variable, optical sizes) for everything by default; **JetBrains Mono**
  as the alternative the reader can pick. `--face` switches both.
- Italic marks labels, captions and asides, never emphasis inside a sentence.
- Sizes: `--text-small` 0.86rem, `--text-label` 0.92rem, `--text-body` 1rem,
  `--text-lead` 1.5rem, `--text-title` 1.9rem; display sizes scale with the viewport.

## The stage

The words carry four steps of contrast: typed letters in `--ink`, the active word in
`--muted`, the next word halfway between `--muted` and `--dim`, the rest in `--dim`. Only the
two words around the caret change, so a keystroke never restyles the line. Before the first
key the caret breathes slowly and a quiet line beside the counter names the language and
the record in this setup; both stop on the first key. `src/stage.ts` stays free of layout
reads during a run, and nothing here adds work per keystroke.

## Space

`--space-1` 6 px, `--space-2` 14 px, `--space-3` 26 px, `--space-4` 44 px, and
`--edge` for the page margin, which grows with the window.

## Motion

| Token | What it is | Use |
| --- | --- | --- |
| `--spring` | stiffness 170, damping 22 | views, panels, anything that arrives |
| `--spring-snappy` | stiffness 300, damping 26 | underlines, highlights, things that follow |
| `--fast` | 160 ms | colour and hover changes |
| `--fade` | 280 ms | overlays fading in and out |
| `--theme` | 500 ms | switching themes |

Both springs are simulated in `src/spring.ts` and handed to CSS as `linear()` curves, so
CSS transitions, WAAPI and the per-frame springs in `src/stage.ts` all share the same
physics. `prefers-reduced-motion` turns movement off.

## Components

| Component | Where | Notes |
| --- | --- | --- |
| Button | `src/styles/controls.css` | pill with a surface and an edge; `primary` is a block of ink, `quiet` has no edge, `small` sits in rows, `danger` is outlined in accent |
| Keycap | `src/styles/controls.css` | `.key`: a key drawn with a heavier bottom edge, used in hints and on buttons |
| Nav track | `src/styles/controls.css` | the places you can go as pills on one track, the current page filled; the app and the subpages share it |
| Segment | `src/ui.ts` | options on a track with a filled thumb that slides to the chosen one on `--spring-snappy` |
| Toggle | `src/ui.ts` | outlined pill with a dot that fills with the accent when on |
| Menu | `src/menu.ts` | opens from a button toward the side with more room, highlight slides between rows, any key that isn't for it closes it and goes to the test |
| Setup bar | `src/setup-bar.ts` | time, words and quote on the track, the other modes in a menu with a line each; length and extras show only when the mode uses them |
| Profile chip | `src/top-bar.ts` | keyprint inside a ring that fills with today's words, name, level, streak, and the xp as a hairline |
| Speed chart | `src/results.ts` | follows the pointer or the arrow keys with a hairline cursor and a dot, and reads the exact point out in its caption |
| Best tag | `src/results.ts` | "new best +4" outlined in accent, or how far below your best a run landed |
| Race cards | `src/race/view.ts` | invite card with the code and a copy button, player cards with keyprint and ready state, head-to-head bars with live speed, result cards side by side |
| Settings row | `src/ui.ts` | label, italic note, control on the right, hairline below |
| Stat row | results, profile | muted label left, tabular value right |
| Command palette | `src/palette.ts` | the one overlay with a surface; highlight slides between rows |
| Key heatmap | `src/heatmap.ts` | keyboard in the language's layout, accent strength = miss rate |
| Activity grid | `src/profile-view.ts` | 53 weeks × 7 days, four accent steps from the year's own quartiles |
| Text page | `src/styles/page.css` | `/about`, `/de`: one column on hairlines, no script, follows the saved theme |
| Not found | `src/notfound.ts` | the test's layout with 404 as the count: retypes the address, wrong letters in accent, offers the closest page |
| Keyprint | `src/avatar.ts` | a mirrored 5 × 5 grid of keys drawn from the username in the current ink; nothing is uploaded or loaded |
| Leaderboard | `src/board.ts` | hairline rows with a keyprint |
| Account dialog | `src/account-view.ts` | an overlay like the palette; sign-in, then username and display name |
| Result card | `src/card.ts` | 1200 × 630 canvas drawn from the live tokens |
| Badge medal | `src/badges.ts` | round medal with a seal's edge: hairline ring (common), double ring (rare), scalloped accent edge (epic), filled seal with engraved rim (legendary); locked ones fade back and show progress as an accent arc |

## Don't

- No gradients, glows or shadows on content. Glass on controls is the one exception, and it
  stops at the control's edge.
- No second accent colour, and no colour without meaning.
- No boxes around sections; use a hairline. Boxes belong to controls and cards you act on.
- No bare words as buttons; anything you can press shows that it can be pressed.
- No animation that runs on its own while someone is typing.
