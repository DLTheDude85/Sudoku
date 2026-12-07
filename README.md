# Sudoku

> A full Sudoku with three difficulties, pencil notes, hints, a mistake limit and a saved game.

![Sudoku screenshot](screenshot.webp)

**Play it live:** <https://devinleetech.com/games/sudoku/index.html>  
Part of my [browser games collection](https://devinleetech.com/games.html) · Category: Puzzle and logic · Build level: Advanced

## How to play

- Fill every row, column and 3 x 3 box with the numbers 1 to 9.
- Tap a square, then a number. Use **Notes** mode for pencil marks, **Undo** to step back, and **Hint** (3 per puzzle) for help.
- Three wrong numbers ends the game.

## Features

- Easy, Medium and Hard puzzles (fewer printed numbers = harder)
- Pencil notes, undo history, hints, mistake limit, timer and pause
- Game saved automatically, so you can close the page and carry on later
- Scoreboard and sound

## What I built and what it shows

- Wrote a **backtracking solver** and a **puzzle generator** that removes numbers only while the puzzle still has exactly one solution.
- Stored pencil notes as a bit mask (one bit per digit) to keep the data small and the maths fast.
- Saved and restored a half-finished game, including notes, mistakes, hints and elapsed time.

## Tech

The board is built from normal HTML elements and styled with CSS, so it stays sharp at any size. The sounds are generated with the Web Audio API, so there are no audio files to download. It is a static site: no server, no build step and no external libraries, so it runs from any static host (I use GitHub and Cloudflare Pages).

## Files

```text
index.html  Page layout
style.css   All styling (paper-and-ink theme)
script.js   Solver, generator, game rules, drawing and saved game
```

## Run it on your own computer

Open `index.html` in a browser. Nothing else is needed. (Optional: run `python3 -m http.server 8000` in this folder and open <http://localhost:8000/index.html>.)

## Customising

`MAX_MISTAKES`, `MAX_HINTS`, `HISTORY_MAX` and the clues-per-difficulty table at the top of `script.js`. Each file starts with comments explaining how it is organised.

## Saved data

Preferences, scoreboard and the game in progress, in `localStorage`. If the browser blocks storage (for example in private mode) the game still works, it just won't remember anything.

## Notes

- The **Back to Games** link in `index.html` points to `../../games.html`, the Games page of my website. If you run this folder on its own, change or remove that link.
- Works with mouse, touch and keyboard where the game allows it, on both phones and desktops.
