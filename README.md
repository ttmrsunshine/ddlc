# A player for DDLC and its mods in the browser

> **This is an unofficial, non-commercial fan project.** It isn't made, approved or supported by Team Salvato or by the
> makers of any mod. *Doki Doki Literature Club!* and everything in it belong to **Team Salvato**, and every mod
> belongs to its makers.
>
> **No games in here.** This repository only contains the player. It contains no story, no music and no pictures of the
> scenes of DDLC, and no mod. Players choose files that they have downloaded themselves. The files stay on their device
> and are never uploaded.
>
> **Please get the official game.** It's free at [teamsalvato.itch.io/ddlc](https://teamsalvato.itch.io/ddlc) and on Steam. You can support its
> creators by buying *Doki Doki Literature Club Plus!*
>
> **Content warning:** DDLC and its mods show depression, self-harm, suicide and very disturbing scenes. They're not for
> children (13+). See the [content warnings](https://ddlc.moe/warning.html).
>
> **Are you the owner of something here, and want it changed or removed?** Write to
> [@mrsunshine_original](https://www.tiktok.com/@mrsunshine_original) on TikTok, and it will be done.

**Play:** https://ttmrsunshine.github.io/ddlc/

## How to play

1. Download DDLC from [teamsalvato.itch.io/ddlc](https://teamsalvato.itch.io/ddlc) (the version for Windows or Mac). This is only needed once.
2. Download a mod if you like (the version for PC), for example from [dokimods.me](https://dokimods.me/mods).
3. Tap **+**, then **Upload ZIP**, and choose the ZIP files, also several at once and in any order. The player finds out what they are, and
   takes the name and the logo from them. A ZIP file inside a ZIP file and an Android version (`.apk`) work, too.
4. Tap the game and choose **Mobile** or **PC**.

*Monika After Story* by the [Monika After Story team](https://www.monikaafterstory.com) is open source, so it doesn't need
a ZIP file: tap **+** and then *Download*. The browser gets all of it (about 140 MB) from the
[repository of its makers](https://github.com/Monika-After-Story/MonikaModDev), and it's on Home when that's finished. It
needs DDLC, too.

The **Tutorial** on Home shows this step by step, and **Remove a game** deletes a game with its save files.

The ZIP files can be deleted after that. Everything is kept in the storage of the browser, so it's gone if the data of
the browser is deleted. On an iPhone or iPad, add the page to the Home Screen first: the app has its own storage.

### What the player does with a mod

Most mods were made with Ren'Py 6 and Python 2 for computers. The player adapts them once, on the device:

* It turns translated scripts (`.rpyc`) back into text, with [unrpyc](https://github.com/CensoredUsername/unrpyc) by
  CensoredUsername (MIT license, see `src/unrpyc`)
* It replaces what has changed since Python 2 and Ren'Py 6, and repairs mistakes that older versions didn't mind
* It adds the scripts of DDLC that a mod relies on
* It adds the mobile version: a big textbox with the picture of the mod, and a touch menu
* It lets the graphics chip put the characters together, which is faster and needs much less memory
* If a mod makes a mistake while it runs, it goes on where that's possible instead of stopping
* It loads pictures and music only when they're needed

Not every mod works.

| | |
| --- | --- |
| **Mobile** | For phones and tablets. Tap to read on. The little button in the top right corner opens the menu: History, Save, Load, Settings, Skip and Auto. On Android, the back button does that, too. |
| **PC** | Like the original: mouse and keyboard, click, Enter or Space to read on, hold Ctrl to skip, Esc for the menu, right click to hide the text, F for full screen. |

| Graphics | |
| --- | --- |
| **Low** | 1280x720 (the size the game was made for), 30 fps, saves battery and memory |
| **Medium** | 1920x1080, 60 fps |
| **High (Original)** | every pixel your screen has, 60 fps |

On phones and tablets, menus and endless background motion slow down to 30 fps to save battery when nobody has touched
the screen for a while, and background motion too slow to notice the difference does so right away.

On all devices, only the part of the screen that has changed is drawn again, see `src/engine/paint.js`.

## Files

| File | |
| --- | --- |
| `index.html`, `port.css`, `port.js` | Home, the page for adding mods, and the page around DDLC |
| `player.html`, `player.css`, `player.js` | the page around the mods |
| `importer.js` | reads the ZIP files and Ren'Py's archives, and keeps what's inside in the browser |
| `renpy-pre.js`, `engine-pre.js`, `renpy-18.js`, `renpy.wasm`, `renpy.data` | the Ren'Py engine for the web |
| `game-18.zip` | the Python part of the engine, and what the player adds to the games |
| `afterstory/` | the player for *Monika After Story* |
| `service-worker.js`, `pwa_catalog.json` | playing without internet |
| `src/` | the source of what was changed in the engine, and `build.py`, which puts it into the archive |

Based on [ddlc-web](https://github.com/allclientry/ddlc-web) by allclientry. Ren'Py is made by Tom Rothamel and others,
see [renpy.org](https://www.renpy.org) for its licenses.
